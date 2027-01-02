// Gate freshness — how long each human-owned gate in docs/product/human-decisions/ has sat
// without recorded movement, reconciled against rollout.md's "next 30 days" list, plus how
// long each open follow-up issue (label:needs-triage — see docs/agents/issue-tracker.md's
// Filing a follow-up section) has waited for a human's triage.
//
// This is a REPORT, not a gate. It always exits 0 and is deliberately not part of
// `pnpm check:repo`: every row it reports on is a human conversation, a regulator's
// queue, or a boat day, so nothing an agent does in this repo can turn one green.
// Failing the build on it would only teach sessions to route around it. What it can do
// is make a stall visible on demand, which is the whole ask (review action item 24).
//
// **Precision is the design problem.** A hand-maintained "last touched" column would go
// stale exactly when the rows it describes do, so nothing here is hand-maintained. Two
// independent kinds of evidence exist, and neither is authoritative alone:
//
//   1. A dated outcome written into the row itself ("Decided 2026-07-30 (Aaron Buxbaum)").
//      A human wrote a date next to an outcome. Strongest signal, and exact.
//   2. The commit that last touched the row's line (`git blame`). Weaker — a typo fix is
//      not movement — but it exists for rows nobody has ever dated. In a shallow clone
//      (CI and this harness both use one) every line older than the graft boundary is
//      attributed to the boundary commit, so that date is only a *lower* bound: the row
//      last changed at or before it. Those ages print as "≥ N days", never as a number
//      the evidence can't carry.
//
// The follow-up tracker needs neither kind of evidence: GitHub stamps `createdAt` on every
// issue, exact and never affected by a shallow clone the way `git blame` is. Aging it is
// reported here for the same reason the gates are, and with the same restraint:
// `pnpm check:follow-ups` deliberately does not fail on an old issue, because an inbox
// waiting on a human's judgment is not a build failure, and nothing under `label:needs-triage`
// is an agent's to close. Issues also carrying `waiting-on-external` (blocked on an upstream
// release or a third party's answer) are aged separately, because "waiting on upstream" is
// only an honest answer for as long as somebody is still checking, and the age is what says
// otherwise. Like `check-follow-ups.mjs`, this section degrades quietly (prints a note, ages
// nothing) when `gh` cannot answer — a network hiccup is not evidence of anything.
//
// **Where the rows live.** Each decision is its own file, `docs/product/human-decisions/H-YYYYMMDD-slug.md`
// (status on a `**Status:**` line, every date anywhere in the file); the verification queue is
// still a table in that directory's README. Until 2026-10-07 both were rows of one
// `docs/product/human-decisions.md`, so a file whose only commit is the split that created it
// takes its blame evidence from that row in the old file, at the commit before the split — the
// split moved words, it did not move a decision.
//
// Time: Biome's `clock` rule guards src/lib, src/db, and src/features — not scripts/ — so
// the bare `new Date()` in `main()` below is in bounds. Every function that reasons about
// time still takes `now` as a parameter, because that is what makes the parsing testable
// (`scripts/gate-freshness.test.mjs`) without a frozen wall clock.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  followUpMetadata,
  followUpStraight,
  LABEL,
  listIssuesByLabel,
  listOpenFollowUps,
  PARKED_LABEL,
  WAITING_LABEL,
} from "./check-follow-ups.mjs";
import { ageClaims, IN_PROGRESS_LABEL, readGitFacts } from "./claims.mjs";
import { MAX_CLAIM_DAYS } from "./expire-claims.mjs";
import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTER_DIR = "docs/product/human-decisions";
const REGISTER = `${REGISTER_DIR}/README.md`;
/** The single-file register the directory was split from, read only for pre-split history. */
const LEGACY_REGISTER = "docs/product/human-decisions.md";
const ROLLOUT = "docs/product/rollout.md";
const DAY_MS = 86_400_000;
/** A gate id: a verification row (`V-02`) or a human decision (`H-YYYYMMDD-slug`). */
const GATE_ID = "(?:V-\\d+|H-\\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*)";

// ---------------------------------------------------------------------------
// Parsing — pure, exported for the unit test.
// ---------------------------------------------------------------------------

/**
 * A row's lifecycle state, collapsed from the register's own status key. "open" is the
 * only one that means a human owes an action right now; "parked" is a deliberate
 * Deferred; "closed" needs nothing. An unrecognised status is treated as open on
 * purpose — a status this script has never seen is not evidence that anything is done.
 */
export function classifyStatus(status) {
  if (/^(Implemented|Validated|Dropped)\b/.test(status)) return "closed";
  if (/^Deferred\b/.test(status)) return "parked";
  return "open";
}

/** The newest `YYYY-MM-DD` written anywhere in a chunk of text, or null. */
export function latestDateIn(text) {
  let newest = null;
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    if (newest === null || match[0] > newest) newest = match[0];
  }
  return newest;
}

/**
 * Every `| <gate id> | <status> | … |` table row in a chunk of the register, with its 1-based
 * line number so `git blame` can be joined onto it. The caller passes the verification queue:
 * the decision index above it lists every decision by id too, and those are read from their
 * own files.
 */
export function parseGateRows(markdown) {
  const rows = [];
  markdown.split("\n").forEach((line, index) => {
    const match = new RegExp(`^\\|\\s*(${GATE_ID})\\s*\\|\\s*([^|]+?)\\s*\\|`).exec(line);
    if (!match) return;
    rows.push({
      id: match[1],
      status: match[2],
      state: classifyStatus(match[2]),
      line: index + 1,
      datedOutcome: latestDateIn(line),
    });
  });
  return rows;
}

/**
 * One decision file: its id from the `# H-YYYYMMDD-slug: …` heading, its status from the `**Status:**`
 * line, and the newest date written anywhere in it. Null for a file that is not a decision.
 */
export function parseDecisionFile(markdown) {
  const id = /^#\s+(H-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*):/m.exec(markdown)?.[1];
  const status = /^(?:- )?\*\*Status:\*\*\s*(.+?)\s*$/m.exec(markdown)?.[1];
  if (!id || !status) return null;
  return {
    id,
    status,
    state: classifyStatus(status),
    line: null,
    datedOutcome: latestDateIn(markdown),
  };
}

/**
 * Gate ids named in a sentence, expanding verification ranges: "V-01–V-03" is three rows, not
 * two, and the middle one is exactly the sort of thing a reconciliation is supposed to catch.
 * A decision id has no successor to count to, so a range of them is written as a list.
 */
export function gateIdsIn(text) {
  const ids = new Set();
  for (const match of text.matchAll(/\bV-(\d+)\s*[–—-]\s*(?:V-)?(\d+)\b/g)) {
    const [, from, to] = match;
    for (let n = Number(from); n <= Number(to); n += 1) {
      ids.add(`V-${String(n).padStart(2, "0")}`);
    }
  }
  for (const match of text.matchAll(new RegExp(`\\b${GATE_ID}`, "g"))) ids.add(match[0]);
  return [...ids].sort();
}

/**
 * The rollout plan's "next 30 days, in order" list: its stated authorship date (which is
 * when the 30-day clock started) and one entry per numbered item, continuation lines
 * folded in so an id mentioned on the second line of an item still counts.
 */
export function parseThirtyDayList(markdown) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^##\s+The next 30 days/.test(line));
  const items = [];
  if (start !== -1) {
    for (const line of lines.slice(start + 1)) {
      if (/^##\s/.test(line)) break;
      const numbered = /^(\d+)\.\s+(.*)$/.exec(line);
      if (numbered) items.push({ number: Number(numbered[1]), text: numbered[2] });
      else if (line.trim() && items.length > 0) items[items.length - 1].text += ` ${line.trim()}`;
    }
  }
  return { writtenOn: /Written (\d{4}-\d{2}-\d{2})/.exec(markdown)?.[1] ?? null, items };
}

/**
 * One follow-up issue, as `scripts/tracker.mjs` reads it. The date comes from GitHub's own
 * `createdAt` — exact, always present, and unaffected by a shallow clone the way `git blame`
 * is.
 */
export function parseFollowUpIssue(issue) {
  const labelNames = new Set((issue.labels ?? []).map((label) => label.name));
  const body = followUpStraight(issue.body ?? "");
  return {
    id: `#${issue.number}`,
    title: issue.title,
    raisedOn: issue.createdAt.slice(0, 10),
    status: labelNames.has(WAITING_LABEL)
      ? "Waiting"
      : labelNames.has(PARKED_LABEL)
        ? "Parked"
        : "Open",
    kind: followUpMetadata(body, "Kind") ?? "—",
    effort: followUpMetadata(body, "Effort") ?? "—",
  };
}

/**
 * Every issue in `issues` (`tracker().listIssues()`), aged
 * against `now` and sorted oldest first, ties broken by id so the report is stable run to run.
 */
export function ageFollowUps(issues, now) {
  return issues
    .map(parseFollowUpIssue)
    .map((entry) => ({ ...entry, days: daysSince(entry.raisedOn, now) }))
    .sort((a, b) => b.days - a.days || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// Ageing — pure, exported for the unit test.
// ---------------------------------------------------------------------------

/** Whole days from an ISO date (or Date) to `now`, floored, never negative. */
export function daysSince(from, now) {
  const at = from instanceof Date ? from.getTime() : Date.parse(`${from}T00:00:00Z`);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.floor((now.getTime() - at) / DAY_MS));
}

/**
 * The best defensible statement about when a row last moved. `blame` is
 * `{ at: Date, bounded: boolean }` or null — `bounded` meaning the blamed commit sits on
 * the shallow graft boundary, so the real edit happened at or before it.
 */
export function movementFor(row, blame, now) {
  if (row.datedOutcome) {
    return {
      on: row.datedOutcome,
      days: daysSince(row.datedOutcome, now),
      atLeast: false,
      evidence: "dated outcome in the row",
    };
  }
  if (blame?.at) {
    const on = blame.at.toISOString().slice(0, 10);
    return {
      on,
      days: daysSince(on, now),
      atLeast: blame.bounded,
      evidence: blame.bounded ? "last edit (history truncated)" : "last edit to the row",
    };
  }
  return { on: null, days: null, atLeast: false, evidence: "no dated outcome, no history" };
}

/**
 * Join the 30-day list onto the register. "Should have started but has not moved" is read
 * strictly: an item is unstarted when it names gate rows and *none* of them has reached a
 * closed state. Items that name no row at all (recruit shops, decide DEMA) are reported
 * as unmeasurable rather than quietly passing — the register cannot see them, and saying
 * so is more useful than a green line that means nothing.
 */
export function reconcileThirtyDays(items, rowsById) {
  return items.map((item) => {
    const ids = gateIdsIn(item.text);
    const known = ids.filter((id) => rowsById.has(id)).map((id) => rowsById.get(id));
    const closed = known.filter((row) => row.state === "closed");
    const newest = known.reduce(
      (best, row) =>
        row.movement.on && (!best || row.movement.on > best) ? row.movement.on : best,
      null,
    );
    return {
      ...item,
      ids,
      unknownIds: ids.filter((id) => !rowsById.has(id)),
      known,
      closedCount: closed.length,
      newestMovement: newest,
      unmeasurable: known.length === 0,
      unstarted: known.length > 0 && closed.length === 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Git evidence.
// ---------------------------------------------------------------------------

function git(args) {
  // `null` already means "this git call could not answer", and a timeout is one
  // more way of not answering -- runBounded has printed which call wedged, so
  // the report degrades to `≥ N` bounds instead of hanging the command.
  const result = runBounded("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  return result.status === 0 ? result.stdout : null;
}

/** Shas at the shallow graft boundary; blame attributions to these are lower bounds. */
function graftedShas() {
  const shallowPath = git(["rev-parse", "--git-path", "shallow"])?.trim();
  if (!shallowPath) return new Set();
  try {
    const absolute = path.isAbsolute(shallowPath) ? shallowPath : path.join(ROOT, shallowPath);
    return new Set(
      readFileSync(absolute, "utf8")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

/**
 * line number -> { at: Date, bounded, sha } for one tracked file, or null when git can't say.
 * @param {string | null} [rev]
 */
function blameByLine(file, grafted, rev = null) {
  const output = git(["blame", "--line-porcelain", ...(rev ? [rev] : []), "--", file]);
  if (!output) return null;
  const byLine = new Map();
  /** @type {string | null} */
  let sha = null;
  /** @type {number | null} */
  let lineNumber = null;
  /** @type {number | null} */
  let authorTime = null;
  for (const line of output.split("\n")) {
    const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line);
    if (header) {
      sha = header[1];
      lineNumber = Number(header[2]);
      authorTime = null;
    } else if (line.startsWith("author-time ")) {
      authorTime = Number(line.slice("author-time ".length)) * 1000;
    } else if (line.startsWith("\t") && lineNumber !== null && authorTime !== null) {
      byLine.set(lineNumber, { at: new Date(authorTime), bounded: grafted.has(sha), sha });
      lineNumber = null;
    }
  }
  return byLine;
}

/** Newest first: `{ sha, at }` for every commit that touched `file`, or null. */
function fileHistory(file) {
  const output = git(["log", "--follow", "--format=%H %at", "--", file]);
  if (output === null) return null;
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, seconds] = line.split(" ");
      return { sha, at: new Date(Number(seconds) * 1000) };
    });
}

/**
 * Blame evidence for each gate id as the single-file register had it just before `splitSha`,
 * the commit that created the per-decision files. Empty when that parent is outside a shallow
 * clone; the caller then falls back to the split commit as a lower bound.
 */
function legacyBlame(splitSha, grafted) {
  const parent = `${splitSha}^`;
  const markdown = git(["show", `${parent}:${LEGACY_REGISTER}`]);
  const byLine = markdown === null ? null : blameByLine(LEGACY_REGISTER, grafted, parent);
  const byId = new Map();
  if (byLine) {
    for (const row of parseGateRows(markdown)) {
      const entry = byLine.get(row.line);
      if (entry) byId.set(row.id, entry);
    }
  }
  return byId;
}

/**
 * The register's blame, keyed by gate id: the last commit to each decision file, and per line
 * for the verification queue in the README. A file or line last touched only by the split that
 * created it reads through to the single-file register's own blame for that row.
 */
function registerBlame(decisionFiles, readmeRows, grafted) {
  const byId = new Map();
  const legacyBySplit = new Map();
  const legacyFor = (splitSha, id) => {
    if (!legacyBySplit.has(splitSha)) legacyBySplit.set(splitSha, legacyBlame(splitSha, grafted));
    return legacyBySplit.get(splitSha).get(id) ?? null;
  };
  let answered = false;

  for (const { id, file } of decisionFiles) {
    const history = fileHistory(file);
    if (!history || history.length === 0) continue;
    answered = true;
    const created = history[history.length - 1];
    const newest = history[0];
    byId.set(
      id,
      history.length > 1
        ? { at: newest.at, bounded: grafted.has(newest.sha) }
        : (legacyFor(created.sha, id) ?? { at: created.at, bounded: true }),
    );
  }

  const readmeHistory = fileHistory(REGISTER);
  const readmeCreated = readmeHistory?.[readmeHistory.length - 1]?.sha ?? null;
  const readmeBlame = blameByLine(REGISTER, grafted);
  if (readmeBlame) answered = true;
  for (const row of readmeRows) {
    const entry = readmeBlame?.get(row.line);
    if (!entry) continue;
    byId.set(
      row.id,
      entry.sha === readmeCreated
        ? (legacyFor(entry.sha, row.id) ?? { ...entry, bounded: true })
        : entry,
    );
  }
  return answered ? byId : null;
}

/** Every `H-YYYYMMDD-slug.md` in the register directory, parsed, with its repo-relative path. */
function readDecisionFiles() {
  return readdirSync(path.join(ROOT, REGISTER_DIR))
    .filter((name) => /^H-\d{8}-.*\.md$/.test(name))
    .map((name) => {
      const file = `${REGISTER_DIR}/${name}`;
      const row = parseDecisionFile(readFileSync(path.join(ROOT, file), "utf8"));
      return row ? { ...row, file } : null;
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Report.
// ---------------------------------------------------------------------------

const pad = (value, width) => String(value).padEnd(width);
const padStart = (value, width) => String(value).padStart(width);
const age = (movement) =>
  movement.days === null ? "—" : `${movement.atLeast ? "≥" : ""}${movement.days}d`;

function printRows(heading, rows) {
  if (rows.length === 0) return;
  console.log(`\n${heading}`);
  console.log(
    `  ${pad("id", 6)}${pad("status", 24)}${pad("last movement", 15)}${padStart("age", 5)}  evidence`,
  );
  for (const row of rows) {
    const status = row.status.length > 22 ? `${row.status.slice(0, 21)}…` : row.status;
    console.log(
      `  ${pad(row.id, 6)}${pad(status, 24)}${pad(row.movement.on ?? "unknown", 15)}` +
        `${padStart(age(row.movement), 5)}  ${row.movement.evidence}`,
    );
  }
}

function printFollowUps(entries, { heading, empty }) {
  console.log(`\n${heading} (label:${LABEL}) — ${entries.length}`);
  if (entries.length === 0) {
    console.log(`  ${empty}`);
    return;
  }
  // The id is the entry's whole address — the slug is how a reader finds the file — so the
  // column grows to the longest one rather than truncating it the way a status cell can be.
  const idWidth = Math.max(4, ...entries.map((entry) => entry.id.length)) + 2;
  console.log(
    `  ${pad("id", idWidth)}${pad("status", 8)}${pad("kind", 13)}${pad("effort", 7)}${padStart("age", 5)}`,
  );
  for (const entry of entries) {
    console.log(
      `  ${pad(entry.id, idWidth)}${pad(entry.status, 8)}${pad(entry.kind, 13)}` +
        `${pad(entry.effort, 7)}${padStart(`${entry.days}d`, 5)}`,
    );
  }
}

/**
 * Who is in flight, and whether they still exist.
 *
 * A stale row is the reason this section is here: it means a session claimed the issue and
 * left nothing behind, so the label is lying and the next reader should take the work. It is
 * still only a report — clearing the claim is a decision, and this prints the evidence for it.
 */
function printClaims(entries, { verifiable }) {
  console.log(`\nClaimed — in flight (label:${IN_PROGRESS_LABEL}) — ${entries.length}`);
  if (entries.length === 0) {
    console.log("  Empty — nothing is claimed, every ready issue is free to pick up.");
    return;
  }
  if (!verifiable) {
    console.log("  git unreadable — claims are listed but none could be checked for staleness.");
  }
  const idWidth = Math.max(4, ...entries.map((entry) => entry.id.length)) + 2;
  console.log(
    `  ${pad("id", idWidth)}${pad("state", 15)}${pad("branch", 40)}${padStart("claimed", 9)}`,
  );
  for (const entry of entries) {
    const branch = entry.claim ? truncate(entry.claim.branch, 38) : "—";
    const age = entry.verdict.days === null ? "—" : `${entry.verdict.days}d ago`;
    console.log(
      `  ${pad(entry.id, idWidth)}${pad(entry.verdict.state, 15)}${pad(branch, 40)}${padStart(age, 9)}`,
    );
    console.log(`       ${truncate(entry.title, 92)}`);
    console.log(`       ${entry.verdict.reason}`);
    const owned = entry.claim ? [...entry.claim.owns, ...entry.claim.alsoTouches] : [];
    if (owned.length > 0) console.log(`       owns ${truncate(owned.join(" "), 86)}`);
    if ((entry.verdict.days ?? 0) > MAX_CLAIM_DAYS) {
      console.log(
        `       past the ${MAX_CLAIM_DAYS}-day expiry: the daily follow-ups run drops it unless an open PR has its branch`,
      );
    }
  }
  const stale = entries.filter((entry) => entry.verdict.state !== "live");
  if (stale.length > 0) {
    console.log(
      `  ${stale.length} of ${entries.length} cannot be confirmed live (${stale
        .map((entry) => entry.id)
        .join(", ")}) — check before assuming the work is taken.`,
    );
  }
}

async function main() {
  const now = new Date();
  const register = readFileSync(path.join(ROOT, REGISTER), "utf8");
  const rollout = readFileSync(path.join(ROOT, ROLLOUT), "utf8");

  const grafted = graftedShas();
  // Only the verification queue is read from the README: the decision index above it lists
  // every decision by id too, and those rows come from their own files.
  const queueAt = register.indexOf("\n## Human verification queue");
  const queue = queueAt === -1 ? "" : register.slice(queueAt);
  const queueOffset = queueAt === -1 ? 0 : register.slice(0, queueAt).split("\n").length - 1;
  const readmeRows = parseGateRows(queue).map((row) => ({ ...row, line: row.line + queueOffset }));
  const decisionRows = readDecisionFiles();
  const blame = registerBlame(decisionRows, readmeRows, grafted);
  const rows = [...decisionRows, ...readmeRows]
    .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }))
    .map((row) => ({
      ...row,
      movement: movementFor(row, blame?.get(row.id) ?? null, now),
    }));
  const rowsById = new Map(rows.map((row) => [row.id, row]));

  const open = rows.filter((row) => row.state === "open").sort(byAgeDescending);
  const parked = rows.filter((row) => row.state === "parked").sort(byAgeDescending);
  const closed = rows.filter((row) => row.state === "closed");

  console.log(`Gate freshness — ${REGISTER_DIR}/, read ${now.toISOString().slice(0, 10)}`);
  console.log(
    `${rows.length} gate rows: ${open.length} open, ${parked.length} deferred, ${closed.length} closed.`,
  );
  if (!blame) {
    console.log("git blame unavailable — ages come only from dates written in the rows.");
  } else if ([...blame.values()].some((entry) => entry.bounded)) {
    console.log(
      "Shallow history: ages marked ≥ are lower bounds — the row last changed at or before that date.",
    );
  }

  printRows("Open — a human owes an action (oldest first)", open);
  printRows("Deferred — parked on purpose, still not closed", parked);

  const { writtenOn, items } = parseThirtyDayList(rollout);
  const reconciled = reconcileThirtyDays(items, rowsById);
  const elapsed = writtenOn ? daysSince(writtenOn, now) : null;
  console.log(
    `\nRollout "next 30 days" (${ROLLOUT}${
      writtenOn ? `, written ${writtenOn} — day ${elapsed} of 30` : ""
    })`,
  );
  for (const item of reconciled) {
    const flag = item.unmeasurable
      ? "NO GATE ROW"
      : item.unstarted
        ? "NOT STARTED"
        : `${item.closedCount}/${item.known.length} closed`;
    const ids = item.ids.length > 0 ? item.ids.join(" ") : "—";
    const moved = item.newestMovement
      ? ` · newest movement ${item.newestMovement}`
      : " · no dated movement";
    console.log(`  ${padStart(`${item.number}.`, 4)} ${pad(flag, 13)} ${pad(ids, 30)}${moved}`);
    console.log(`       ${truncate(item.text, 92)}`);
    if (item.unknownIds.length > 0) {
      console.log(`       names ${item.unknownIds.join(" ")}, absent from the register`);
    }
  }

  const followUpIssues = listOpenFollowUps(ROOT);
  if (followUpIssues === null) {
    console.log(`\nFollow-up issues (label:${LABEL}) — could not read GitHub, skipped.`);
  } else {
    const waiting = followUpIssues.filter((issue) =>
      (issue.labels ?? []).some((label) => label.name === WAITING_LABEL),
    );
    const inbox = followUpIssues.filter((issue) => !waiting.includes(issue));
    printFollowUps(ageFollowUps(inbox, now), {
      heading: "Follow-up issues — awaiting triage",
      empty: "Empty — nothing filed is waiting on a human.",
    });
    // Reported separately, and reported at all: an issue parked on somebody else's
    // release still rots, and "waiting on upstream" is only an honest answer for as
    // long as somebody is still checking. The age is the thing that says otherwise.
    printFollowUps(ageFollowUps(waiting, now), {
      heading: "Follow-up issues — waiting on somebody else",
      empty: "Empty — nothing is blocked outside this repo.",
    });
  }

  const claimIssues = listIssuesByLabel(ROOT, {
    label: IN_PROGRESS_LABEL,
    comments: true,
    what: "claims",
  });
  if (claimIssues === null) {
    console.log(
      `\nClaimed — in flight (label:${IN_PROGRESS_LABEL}) — could not read GitHub, skipped.`,
    );
  } else {
    const facts = readGitFacts(ROOT);
    printClaims(ageClaims(claimIssues, facts, now), { verifiable: facts !== null });
  }

  const stalled = reconciled.filter((item) => item.unstarted);
  const unmeasurable = reconciled.filter((item) => item.unmeasurable);
  console.log(`\n${listSummary(stalled, reconciled.length, "have no closed gate row")}`);
  console.log(
    listSummary(unmeasurable, reconciled.length, "name no gate row — check those by hand"),
  );
  console.log("Report only — nothing here fails a build, and nothing here is an agent's to close.");
}

function listSummary(matched, total, phrase) {
  const numbers = matched.map((item) => item.number).join(", ");
  return `${matched.length} of ${total} listed items ${phrase}${numbers ? ` (${numbers})` : ""}.`;
}

function byAgeDescending(a, b) {
  if (a.movement.days === null) return -1;
  if (b.movement.days === null) return 1;
  return b.movement.days - a.movement.days || a.id.localeCompare(b.id);
}

function truncate(text, width) {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
