#!/usr/bin/env node
// A pull request that loosens the rules that judge it says so in plain words and has a fresh reviewer read just that part.
//
// The tests, coverage floors, ratchets and `check:*` scripts decide whether a change is fine, so
// they are what an agent in a hurry could quietly weaken to turn a red check green, and with nobody
// reading the diff, nothing else would notice. This reads the diff for the ways that happens:
//
//   - a test file deleted (unless the code it tested was deleted with it), or a test that lost
//     assertions, gained a `.skip`, `.todo` or `.only`, or whose expected answer or matcher changed
//     (`toBe(100)` became `toBe(90)`; `toEqual({...})` became `toBeTruthy()`);
//   - a coverage floor lowered or removed, a stored allowance raised;
//   - a check script, the CI workflow, a lint or build or test setting, the shared test harness
//     or the rules agents follow edited (a removed line) or deleted.
//
// Such a pull request must carry a `## Rules changed` section saying in plain words what loosened
// and why, and a `referee-reviewer` line under `## Reviews launched`: a fresh agent that reads only
// those edits and answers whether they make a bad change easier to merge. Additions that only
// tighten (a new test, a higher floor, a new check) are listed and need nothing.
//
// It cannot tell whether the loosening is right. It makes sure a person or a second reader was
// shown it, and that the risk card puts it where Aaron reads. The author's sentence is quoted on
// the card as the author's account, not as a finding.
//
//   node scripts/check-referee-edits.mjs --base <ref> [--head HEAD] --body-file <path> [--out <json>]
//   node scripts/check-referee-edits.mjs --base <ref> --explain      (what to hand the reviewer)
//
// CI runs it in the `Reviews` job on every pull request, against the stack's base, and hands the
// JSON to the risk card. Heuristics over source text, so it over-reports a little and says what it saw.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { reviewLaunched, reviewReceived, reviewsSection } from "./check-pr-body.mjs";
import { exceptionTags } from "./exception-tags.mjs";
import {
  areasOf,
  escapeHtml,
  isTestFile,
  ruleFileKind,
  SNAPSHOT_FILE,
} from "./guardrail-areas.mjs";
import { isAncestor, localReceipts, postedReceipts } from "./review-receipt.mjs";
import { bodySection } from "./risk-card.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { parseNameStatus } from "./warn-untested-logic.mjs";

export const REFEREE_AGENT = "referee-reviewer";

/** Areas where a weakened test is a decision for Aaron rather than a line in a list. */
const WEIGHTY = new Set(["money", "safety", "privacy", "offline"]);

// --- reading source ---------------------------------------------------------------------------

/** Source with comments removed, so a commented-out assertion is not counted. */
function withoutComments(source) {
  return String(source)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** How many tests, assertions and switched-off tests a test file holds. */
export function testCounts(source) {
  const text = withoutComments(source);
  const count = (re) => text.match(re)?.length ?? 0;
  return {
    tests: count(/(?:^|[\s;(])(?:it|test)(?:\.(?:each|concurrent|fails|for))?\s*[(`]/gm),
    assertions: count(/\b(?:expect(?:\.soft)?|assert(?:\.\w+)?)\s*\(|\.toThrow|\.rejects\b/g),
    switchedOff: count(
      /\b(?:it|test|describe)\.(?:skip|todo|fixme|only)\b|\bx(?:it|describe)\s*\(|@quarantine\b/g,
    ),
  };
}

/** What a changed test file lost, given its text before and after; `after` null means deleted. */
export function testLoss(before, after) {
  const was = testCounts(before);
  if (after === null)
    return { deleted: true, tests: was.tests, assertions: was.assertions, switchedOff: 0 };
  const now = testCounts(after);
  return {
    deleted: false,
    tests: Math.max(0, was.tests - now.tests),
    assertions: Math.max(0, was.assertions - now.assertions),
    switchedOff: Math.max(0, now.switchedOff - was.switchedOff),
  };
}

const STRONG = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "toBeCloseTo",
  "toHaveLength",
  "toThrow",
  "toThrowError",
  "toHaveBeenCalledWith",
  "toHaveBeenCalledTimes",
  "toBeNull",
  "toBeUndefined",
  "toBeFalsy",
]);
const WEAK = new Set([
  "toBeTruthy",
  "toBeDefined",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toContain",
  "toMatchObject",
  "toBeInstanceOf",
  "toHaveBeenCalled",
  "toMatch",
]);

/** `expect(subject).matcher(args)` on one line, or null. */
export function parseExpect(line) {
  const match = String(line)
    .trim()
    .match(/^(?:await\s+)?expect\((.*)\)\.((?:not\.|resolves\.|rejects\.)*)(to\w+)\((.*)\);?$/);
  if (!match) return null;
  return { subject: match[1], prefix: match[2], matcher: match[3], args: match[4] };
}

/** Hunks of a `git diff -U0` text: `{ file, removed, added }` with the lines' own text. */
export function parseHunks(patch) {
  const hunks = [];
  let file = null;
  let fallback = null;
  let hunk = null;
  for (const line of String(patch).split("\n")) {
    if (line.startsWith("--- ")) {
      fallback = line.startsWith("--- a/") ? line.slice(6) : null;
    } else if (line.startsWith("+++ ")) {
      file = line.startsWith("+++ b/") ? line.slice(6) : fallback;
      hunk = null;
    } else if (line.startsWith("@@")) {
      hunk = { file, removed: [], added: [] };
      hunks.push(hunk);
    } else if (hunk && line.startsWith("-")) hunk.removed.push(line.slice(1));
    else if (hunk && line.startsWith("+")) hunk.added.push(line.slice(1));
  }
  return hunks.filter((entry) => entry.file);
}

/**
 * Expectations whose answer or strength changed in place: `expect(x).toBe(100)` becoming
 * `toBe(90)`, or `toEqual(...)` becoming `toBeTruthy()`. Moves and rewrites that change the
 * subject are not paired, so they are not reported (a heuristic that stays quiet when unsure).
 */
export function changedExpectations(hunks) {
  const found = [];
  for (const hunk of hunks) {
    if (!isTestFile(hunk.file)) continue;
    const added = hunk.added.map(parseExpect).filter(Boolean);
    const used = new Set();
    for (const old of hunk.removed.map(parseExpect).filter(Boolean)) {
      const at = added.findIndex(
        (now, index) =>
          !used.has(index) &&
          now.subject === old.subject &&
          now.prefix === old.prefix &&
          (now.matcher !== old.matcher || now.args !== old.args),
      );
      if (at === -1) continue;
      used.add(at);
      const now = added[at];
      if (now.matcher === old.matcher) {
        found.push({
          file: hunk.file,
          kind: "answer",
          subject: old.subject,
          was: old.args,
          became: now.args,
        });
      } else if (STRONG.has(old.matcher) && WEAK.has(now.matcher)) {
        found.push({
          file: hunk.file,
          kind: "weaker",
          subject: old.subject,
          was: old.matcher,
          became: now.matcher,
        });
      }
    }
  }
  return found;
}

// --- floors, ratchets, allowances -------------------------------------------------------------

const TAG_NAME = /\b([a-z]+(?:-[a-z]+)*)-ok\b/g;
const SCRIPT_TEST = /^scripts\/.*\.test\.mjs$/;
const TAGGABLE = /\.(?:[cm]?[jt]sx?|yml)$/;
const DEAD_COPY_LIST = /\bUNREACHED_OK = \[([^\]]*)\]/;

/** What a file excuses from a fixed limit, one name each: its `<tag>-ok:` tags and the dead copy keys it lists. */
export function excuses(file, source) {
  if (!source || !TAGGABLE.test(file)) return [];
  const names = new Set([...source.matchAll(TAG_NAME)].map((match) => match[1]));
  names.delete("mutation");
  const held = [...names].filter((name) => name === "file-length" || !SCRIPT_TEST.test(file));
  const hash = file.endsWith(".yml");
  const listed = DEAD_COPY_LIST.exec(source)?.[1].match(/"[^"]+"/g) ?? [];
  return [
    ...held.flatMap((name) => exceptionTags(source, name, { hash }).map(() => name)),
    ...listed,
  ];
}

/** Every number in a JSON value, keyed by its path. */
export function numericLeaves(value, prefix = "", into = new Map()) {
  if (typeof value === "number") into.set(prefix, value);
  else if (Array.isArray(value))
    for (const [i, item] of value.entries()) numericLeaves(item, `${prefix}[${i}]`, into);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "//" || key === "note") continue;
      numericLeaves(item, prefix ? `${prefix}.${key}` : key, into);
    }
  }
  return into;
}

/** Floors that fell, or whose file is no longer measured though it still exists. */
export function loweredFloors(before, after, exists = () => true) {
  const was = numericLeaves(before);
  const now = numericLeaves(after);
  const lowered = [];
  for (const [key, value] of was) {
    if (!key.startsWith("src/")) continue;
    if (!now.has(key)) {
      if (exists(key)) lowered.push({ key, was: value, now: null });
    } else if (now.get(key) < value) lowered.push({ key, was: value, now: now.get(key) });
  }
  return lowered.toSorted((a, b) => a.key.localeCompare(b.key));
}

/** A ratchet key in words: `architecture.src/db/accounts/auth.ts` is "the architecture allowance for `src/db/accounts/auth.ts`". */
export function allowanceName(key) {
  const dot = key.indexOf(".");
  const guard = dot === -1 ? key : key.slice(0, dot);
  const rest = (dot === -1 ? "" : key.slice(dot + 1)).replace(/^budgets\./, "");
  return rest ? `the ${guard} allowance for \`${rest}\`` : `the ${guard} allowance`;
}

/** Ratchet allowances that rose, or appeared above zero. */
export function raisedAllowances(before, after) {
  const was = numericLeaves(before);
  const raised = [];
  for (const [key, value] of numericLeaves(after)) {
    const old = was.get(key) ?? 0;
    if (value > old) raised.push({ key, was: old, now: value });
  }
  return raised.toSorted((a, b) => a.key.localeCompare(b.key));
}

/** Reasons newly added to any `//absorbed` list: each is a recorded loosening and says why. */
export function newAbsorbedReasons(before, after) {
  const reasons = [];
  const walk = (was, now) => {
    if (!now || typeof now !== "object") return;
    for (const [key, value] of Object.entries(now)) {
      if (key === "//absorbed" && Array.isArray(value)) {
        const seen = new Set(
          (Array.isArray(was?.[key]) ? was[key] : []).map((item) => JSON.stringify(item)),
        );
        for (const item of value)
          if (!seen.has(JSON.stringify(item)) && item?.why) reasons.push(String(item.why));
      } else walk(was?.[key], value);
    }
  };
  walk(before, after);
  return reasons;
}

// --- rule files -------------------------------------------------------------------------------

// --- the verdict ------------------------------------------------------------------------------

const GENERIC_NONE = /^(?:none|n\/a|na|no|nothing|-+|—|\.+)\.?$/i;

/** The author's `## Rules changed` answer, or "" when it is empty or only "none". */
export function statementOf(body) {
  const text = bodySection(body, "Rules changed").replace(/\s+/g, " ").trim();
  return text.length >= 20 && !GENERIC_NONE.test(text) ? text : "";
}

/** Whether a biome.json patch adds a `"!…"` line, which exempts a path from the rules it scopes. */
const addsExclusion = (file, hunks) =>
  file === "biome.json" &&
  hunks.some((hunk) => hunk.file === file && hunk.added.some((line) => /^\s*"!/.test(line)));

const PINNED_ACTION =
  /^(?<name>\s*(?:-\s+)?uses:\s+(?<repo>[\w.-]+\/[\w.-]+)(?:\/[\w.-]+)*)@(?<sha>[0-9a-f]{40})\s+#\s*(?<release>v\d+(?:\.\d+)*)\s*$/;
const PINNED_SCHEMA =
  /^(?<name>\s*"\$schema":\s*"https:\/\/biomejs\.dev\/schemas)\/(?<release>\d+\.\d+\.\d+)\/schema\.json",?\s*$/;
const PINS = { ci: PINNED_ACTION, lint: PINNED_SCHEMA };

function isOlderRelease(now, was) {
  return now.localeCompare(was, "en", { numeric: true }) < 0;
}

/**
 * Whether every changed line of a rule file is a pinned version moving forward in place. An action's
 * new commit must be the one `releaseCommit(repo, release)` answers for the release beside it.
 */
export function onlyMovesVersions(file, hunks, releaseCommit) {
  const pin = PINS[ruleFileKind(file)?.kind];
  const own = hunks.filter((hunk) => hunk.file === file);
  if (!pin || own.length === 0) return false;
  const movesForward = (line, added) => {
    const was = line.match(pin)?.groups;
    const now = added.match(pin)?.groups;
    if (!was || !now || was.name !== now.name) return false;
    if (isOlderRelease(now.release, was.release)) return false;
    return !now.repo || releaseCommit(now.repo, now.release) === now.sha;
  };
  return own.every(
    ({ removed, added }) =>
      removed.length > 0 &&
      removed.length === added.length &&
      removed.every((line, at) => movesForward(line, added[at])),
  );
}

/** Rule files that decide what every later change is told or allowed to skip. */
const JUDGES = new Set(["verdict", "allowlist", "policy"]);

/**
 * Rule files where a line that is only added can still loosen: `continue-on-error: true` on a job,
 * an early `return` in the verdict, a drill that skips itself. Such a change is shown as something
 * to watch, never as protection, and is not counted as a tightening.
 */
const ADDING_CAN_LOOSEN = new Set(["ci", "verdict", "mutation", "policy"]);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const quote = (text, limit = 220) => {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit).replace(/\s+\S*$/, "")}…`;
};
/** `quote` for text an author wrote that lands outside a code span: made safe for a comment. */
const quoteProse = (text, limit = 220) => {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length <= limit
    ? escapeHtml(flat)
    : `${escapeHtml(flat.slice(0, limit).replace(/\s+\S*$/, ""))}…`;
};

/**
 * What the referee found, from measured data. Pure.
 *
 *   changes   [{ path, status, added, removed }]
 *   before / after   `(path) => text | null` for the file at the fork and at the head
 *   hunks     parseHunks(-U0 patch over the changed files)
 *   body      the pull request body
 */
export function refereeReport({
  changes,
  before,
  after,
  hunks,
  body,
  releaseCommit = () => null,
  excusable = () => true,
}) {
  const statement = statementOf(body);
  const reason = statement
    ? `The author's reason: "${quoteProse(statement)}"`
    : "No reason was given.";
  const needsEyes = [];
  const watch = [];
  const protects = [];
  let loosens = 0;
  let tightens = 0;

  const deleted = new Set(
    changes.filter((change) => change.status === "D").map((change) => change.path),
  );
  const sourceFor = (test) => {
    const stem = test.replace(/\.(?:test|spec)(?:\.[\w-]+)*\.[cm]?[jt]sx?$/, "");
    return [".ts", ".tsx", ".mjs", ".js"].map((ext) => `${stem}${ext}`);
  };
  // A money or safety file's edit asks a person (an item with a question); any other file's is a
  // sentence to watch, because the card prints a watch entry as the text it is.
  const record = (file, entry) =>
    areasOf(file).some((id) => WEIGHTY.has(id)) ? needsEyes.push(entry) : watch.push(entry.what);
  const item = (file, what, ask) => ({ what: `${what} (\`${file}\`).`, ask: `${ask} ${reason}` });

  for (const change of changes) {
    if (!isTestFile(change.path)) continue;
    if (SNAPSHOT_FILE.test(change.path)) {
      if (change.status === "A" || change.removed === 0) continue;
      loosens += 1;
      record(
        change.path,
        item(
          change.path,
          change.status === "D"
            ? "A stored snapshot was deleted: the expected answers it held are gone"
            : `A stored snapshot's expected answer changed (${plural(change.removed, "line")} removed, ${change.added} added)`,
          "Was the old answer wrong, or was the code made to fit?",
        ),
      );
      continue;
    }
    if (change.status === "D") {
      if (sourceFor(change.path).some((source) => deleted.has(source))) continue;
      const loss = testLoss(before(change.path) ?? "", null);
      if (loss.tests === 0 && loss.assertions === 0) continue;
      loosens += 1;
      record(
        change.path,
        item(
          change.path,
          `A test file was deleted (${plural(loss.tests, "test")}, ${plural(loss.assertions, "check")}) and the code it tested was not`,
          "Is that behavior still protected somewhere?",
        ),
      );
    } else if (change.status === "M") {
      const loss = testLoss(before(change.path) ?? "", after(change.path) ?? "");
      if (loss.switchedOff > 0) {
        loosens += 1;
        record(
          change.path,
          item(
            change.path,
            `${plural(loss.switchedOff, "test")} switched off (skipped, set to do later or run alone)`,
            "Why is it safe to not run it?",
          ),
        );
      }
      const weighty = areasOf(change.path).some((id) => WEIGHTY.has(id));
      if (loss.assertions >= (weighty ? 1 : 5)) {
        const was = testCounts(before(change.path) ?? "");
        const now = testCounts(after(change.path) ?? "");
        loosens += 1;
        record(
          change.path,
          item(
            change.path,
            `A test now makes ${plural(loss.assertions, "check")} fewer (${was.assertions} before, ${now.assertions} now)`,
            "Did the rule get simpler, or did the test get weaker?",
          ),
        );
      }
    }
  }

  for (const found of changedExpectations(hunks)) {
    loosens += 1;
    const words =
      found.kind === "answer"
        ? `A test's expected answer changed: \`${quote(found.subject, 60)}\` was expected to be ${quote(found.was, 60)} and is now ${quote(found.became, 60)}`
        : `A test's check got weaker: \`${quote(found.subject, 60)}\` was held to \`${found.was}\` and is now held to \`${found.became}\``;
    record(
      found.file,
      item(found.file, words, "Was the old answer wrong, or was the code made to fit?"),
    );
  }

  const floorPatches = (file, parse) => {
    if (!changes.some((change) => change.path === file)) return null;
    const read = (text) => {
      try {
        return JSON.parse(text ?? "{}");
      } catch {
        return {};
      }
    };
    return parse(read(before(file)), read(after(file)));
  };

  floorPatches("scripts/coverage-floors.json", (was, now) => {
    for (const lowered of loweredFloors(was, now, (key) => after(key) !== null)) {
      loosens += 1;
      needsEyes.push(
        item(
          lowered.key,
          `A coverage floor was ${lowered.now === null ? "removed" : `lowered from ${lowered.was}% to ${lowered.now}%`}: fewer branches of this safety file must be tested`,
          "Is the lower bar deliberate?",
        ),
      );
    }
    for (const why of newAbsorbedReasons(was, now)) {
      watch.push(`A floor fall was recorded with this reason: "${quoteProse(why)}"`);
    }
    return null;
  });
  floorPatches("scripts/mutation/floors.json", (was, now) => {
    for (const lowered of loweredFloors(was, now, (key) => after(key) !== null)) {
      loosens += 1;
      needsEyes.push(
        item(
          lowered.key,
          `A breakage-drill score floor was ${lowered.now === null ? "removed" : `lowered from ${lowered.was}% to ${lowered.now}%`}: fewer deliberate breaks of this file must be caught`,
          "Is the lower bar deliberate?",
        ),
      );
    }
    for (const why of newAbsorbedReasons(was, now)) {
      watch.push(`A breakage-drill floor fall was recorded with this reason: "${quoteProse(why)}"`);
    }
    return null;
  });
  floorPatches("scripts/cross-shop-coverage.json", (was, now) => {
    const raised =
      before("scripts/cross-shop-coverage.json") === null ? [] : raisedAllowances(was, now);
    if (raised.length > 0) {
      loosens += 1;
      needsEyes.push({
        what: `The count of database functions the cross-shop sweep cannot check yet went up (${raised
          .map((entry) => `${entry.was} to ${entry.now}`)
          .join(", ")}): more of them can now hand one shop's rows to another unseen.`,
        ask: `Is that deliberate? ${reason}`,
      });
    }
    return null;
  });
  const excused = new Map();
  for (const { path: file } of changes.filter(({ path }) => excusable(path))) {
    const tally = (names, step) => {
      for (const name of names) {
        const kind = excused.get(name) ?? { more: 0, files: new Map() };
        kind.more += step;
        kind.files.set(file, (kind.files.get(file) ?? 0) + step);
        excused.set(name, kind);
      }
    };
    tally(excuses(file, after(file)), 1);
    tally(excuses(file, before(file)), -1);
  }
  const risen = [...excused.values()].filter(({ more }) => more > 0);
  const newExcuses = risen.reduce((sum, { more }) => sum + more, 0);
  if (newExcuses > 0) {
    loosens += 1;
    const rose = risen.flatMap(({ files }) => [...files].filter(([, more]) => more > 0));
    const files = [...new Set(rose.map(([file]) => `\`${file}\``))];
    needsEyes.push({
      what: `${plural(newExcuses, "place was", "places were")} excused from a fixed limit with a tag or a listed name: ${files.slice(0, 3).join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}.`,
      ask: `Could the code meet the limit instead? ${reason}`,
    });
  }
  const ruleEdits = [];
  for (const change of changes) {
    const kind = ruleFileKind(change.path);
    if (!kind || kind.kind === "floors") continue;
    if (change.status === "A" && kind.kind === "allowlist") {
      loosens += 1;
      ruleEdits.push({ ...change, ...kind, how: "edited" });
    } else if (change.status === "A" && ADDING_CAN_LOOSEN.has(kind.kind)) {
      ruleEdits.push({ ...change, ...kind, how: "grew" });
    } else if (change.status === "A") {
      tightens += 1;
      ruleEdits.push({ ...change, ...kind, how: "added" });
    } else if (change.status === "D") {
      loosens += 1;
      ruleEdits.push({ ...change, ...kind, how: "removed" });
    } else if (onlyMovesVersions(change.path, hunks, releaseCommit)) {
      ruleEdits.push({ ...change, ...kind, how: "bumped" });
    } else if (kind.kind === "lint" && addsExclusion(change.path, hunks)) {
      loosens += 1;
      ruleEdits.push({ ...change, ...kind, how: "exempted" });
    } else if (
      kind.kind === "allowlist"
        ? change.added > 0
        : kind.kind === "policy"
          ? change.added + change.removed > 0
          : change.removed > 0
    ) {
      // The sweep's skip list loosens when an entry is added, the drill policy when anything in it
      // moves (a block can become a warn in one word); every other rule file when a line goes.
      loosens += 1;
      ruleEdits.push({ ...change, ...kind, how: "edited" });
    } else if (ADDING_CAN_LOOSEN.has(kind.kind)) {
      ruleEdits.push({ ...change, ...kind, how: "grew" });
    } else {
      tightens += 1;
      ruleEdits.push({ ...change, ...kind, how: "extended" });
    }
  }
  for (const edit of ruleEdits) {
    if (edit.how === "removed") {
      needsEyes.push(
        item(
          edit.path,
          `${edit.words[0].toUpperCase()}${edit.words.slice(1)} was deleted`,
          "Is the rule it held still held somewhere?",
        ),
      );
    } else if (edit.how === "edited" && JUDGES.has(edit.kind)) {
      // What judges every later change: a person is asked, not just told.
      needsEyes.push(
        item(
          edit.path,
          `${edit.words[0].toUpperCase()}${edit.words.slice(1)} was edited, ${plural(edit.removed, "line")} removed and ${edit.added} added`,
          "Does the edit make a bad change easier to merge or harder to see?",
        ),
      );
    } else if (edit.how === "exempted") {
      needsEyes.push(
        item(
          edit.path,
          'A lint rule\'s scope gained an exclusion (a `"!…"` line): a file or folder it judged is now exempt',
          "Why may that path skip the rule?",
        ),
      );
    } else if (edit.how === "bumped") {
      watch.push(
        `Only a pinned version moved in ${edit.words} (${plural(edit.added, "line")} of \`${edit.path}\`).`,
      );
    } else if (edit.how === "grew") {
      watch.push(
        `${edit.words[0].toUpperCase()}${edit.words.slice(1)} grew by ${plural(edit.added, "line")} (\`${edit.path}\`); an added line can switch a check off, so this is not counted as protection.`,
      );
    } else if (edit.how === "edited") {
      watch.push(
        `The rules changed: ${edit.words} was edited, ${plural(edit.removed, "line")} removed and ${edit.added} added (\`${edit.path}\`).`,
      );
    } else {
      protects.push(
        `${edit.how === "added" ? "Added" : "Extended"} ${edit.words} (\`${edit.path}\`).`,
      );
    }
  }

  const suppressions = hunks
    .filter((hunk) => /^src\//.test(hunk.file) && !isTestFile(hunk.file))
    .flatMap((hunk) =>
      hunk.added
        .filter((line) =>
          /biome-ignore|@ts-ignore|@ts-expect-error|mutation-ok|diveday:allow-|\b(?:effect|length|state|copy-type|source-read|mock|english|voice)-ok:|i18n-exempt|including(?:Removed|Deleted)\(/.test(
            line,
          ),
        )
        .map(() => hunk.file),
    );
  if (suppressions.length > 0) {
    watch.push(
      `${plural(suppressions.length, "rule was")} switched off in product code with a written excuse (${[
        ...new Set(suppressions),
      ]
        .slice(0, 3)
        .map((file) => `\`${file}\``)
        .join(", ")}${new Set(suppressions).size > 3 ? " and more" : ""}).`,
    );
  }

  if (loosens === 0 && needsEyes.length === 0) {
    protects.unshift(
      "Referee: no test was deleted or weakened, no floor lowered, no check loosened.",
    );
  }
  return { loosens, tightens, needsEyes, watch, protects, statement };
}

/**
 * Whether the body answers for a loosening: a `## Rules changed` sentence, and a `referee-reviewer`
 * line under `## Reviews launched` unless
 * its receipt is already here (`reviewed`). Returns the sentences to fix, empty when none.
 */
export function refereeProblems({ loosens }, body, { reviewed = false } = {}) {
  if (loosens === 0) return [];
  const problems = [];
  if (!statementOf(body)) {
    problems.push(
      `This pull request loosens a rule (${plural(loosens, "change")}) and its "## Rules changed" section says nothing. Write one or two plain sentences: what got looser, and why that is safe. "none" is not an answer to a pull request that edits a test's expected answer, lowers a floor or edits a check.`,
    );
  }
  if (!reviewed && !reviewLaunched(reviewsSection(body), REFEREE_AGENT)) {
    problems.push(
      `This pull request loosens a rule and its "## Reviews launched" section does not record a \`${REFEREE_AGENT}\` run. Launch it on the rule changes (\`node scripts/check-referee-edits.mjs --base origin/main --explain\` prints what to hand it) and write what it found; "not needed" is no answer once a rule loosened.`,
    );
  }
  return problems;
}

// --- running against git ----------------------------------------------------------------------

function git(args) {
  return String(
    readBounded("git", args, {
      encoding: "utf8",
      // A file the base does not have is expected (a new floors file); keep git's complaint out of
      // the job log, where it reads like a failure.
      stdio: ["ignore", "pipe", "pipe"],
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
      maxBuffer: 256 * 1024 * 1024,
    }),
  );
}

function shown(rev, file) {
  try {
    return git(["show", `${rev}:${file}`]);
  } catch {
    return null;
  }
}

/** The commit GitHub says an action's release tag points at, or null when it cannot answer. */
function publishedCommit(repo, release) {
  try {
    return String(
      readBounded("gh", ["api", `repos/${repo}/commits/${release}`, "--jq", ".sha"], {
        encoding: "utf8",
        timeoutMs: SUBPROCESS_TIMEOUTS.ghHookRead,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ).trim();
  } catch {
    return null;
  }
}

/** The report for `base...head`, with the git reads in one place. */
export function reportFor({ base, head, body }) {
  const range = `${base}...${head}`;
  const fork = git(["merge-base", base, head]).trim();
  const status = parseNameStatus(git(["diff", "--name-status", "--no-renames", range]));
  const numstat = new Map(
    git(["diff", "--numstat", "--no-renames", range])
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [added, removed, ...rest] = line.split("\t");
        return [rest.join("\t"), { added: Number(added) || 0, removed: Number(removed) || 0 }];
      }),
  );
  const changes = status.map(({ status: code, path: file }) => ({
    path: file,
    status: code,
    added: numstat.get(file)?.added ?? 0,
    removed: numstat.get(file)?.removed ?? 0,
  }));
  const interesting = changes
    .filter((change) => change.status !== "D")
    .filter(
      (change) =>
        isTestFile(change.path) ||
        /^(?:src|\.github)\//.test(change.path) ||
        change.path === "biome.json",
    )
    .map((change) => change.path);
  const patch =
    interesting.length > 0 ? git(["diff", "-U0", "--no-renames", range, "--", ...interesting]) : "";
  const movedTags = new Set(
    git(["diff", "-G-ok:", "--name-only", "--no-renames", range]).split("\n"),
  );
  const report = refereeReport({
    changes,
    before: (file) => shown(fork, file),
    after: (file) => shown(head, file),
    hunks: parseHunks(patch),
    body,
    releaseCommit: publishedCommit,
    excusable: (file) => movedTags.has(file) || file === "scripts/check-bundle-reach.mjs",
  });
  return { report, changes, fork };
}

function parseArgs(argv) {
  const args = { head: "HEAD" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--explain") args.explain = true;
    else if (["--base", "--head", "--body-file", "--out"].includes(arg)) {
      args[arg.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
    } else {
      console.error(`check-referee-edits: unknown argument ${arg}`);
      process.exit(2);
    }
  }
  return args;
}

/** Whether a referee receipt counts for `head`, which is not HEAD: CI runs this from the base's worktree. */
function refereeReceived({ fork, head }) {
  const pr = Number(process.env.PR_NUMBER);
  let posted = [];
  if (Number.isInteger(pr) && pr > 0) {
    try {
      posted = postedReceipts(pr);
    } catch (error) {
      console.warn(`referee-edits: could not read review receipts on #${pr} — ${error.message}`);
    }
  }
  const onBranch = (sha) => isAncestor(sha, head) && !isAncestor(sha, fork);
  return reviewReceived(REFEREE_AGENT, [...localReceipts(), ...posted], onBranch, isAncestor);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = args.base ?? "origin/main";
  const body =
    args.bodyFile && existsSync(args.bodyFile) ? readFileSync(args.bodyFile, "utf8") : "";
  const { report, changes, fork } = reportFor({ base, head: args.head, body });
  if (args.explain) {
    const rule = changes.filter((change) => ruleFileKind(change.path) || isTestFile(change.path));
    for (const change of rule) {
      if (change.status === "A") continue;
      const text = git([
        "diff",
        "-U3",
        "--no-renames",
        `${fork}...${args.head}`,
        "--",
        change.path,
      ]);
      console.log(
        `=== ${change.path} (${change.status}) ===\n${text.slice(0, 6000)}${text.length > 6000 ? "\n… cut" : ""}`,
      );
    }
    return 0;
  }
  const reviewed = report.loosens > 0 && refereeReceived({ fork, head: args.head });
  const problems = refereeProblems(report, body, { reviewed });
  const json = {
    schema: 1,
    loosens: report.loosens,
    statementOk: report.loosens === 0 || Boolean(report.statement),
    statement: report.statement,
    needsEyes: report.needsEyes,
    watch: report.watch,
    protects: report.protects,
    problems,
  };
  if (args.out) {
    mkdirSync(path.dirname(args.out), { recursive: true });
    writeFileSync(args.out, `${JSON.stringify(json, null, 2)}\n`);
  }
  if (problems.length > 0) {
    console.error("referee-edits: a rule was loosened without saying so\n");
    for (const problem of problems) console.error(`- ${problem}`);
    console.error("");
    for (const line of [...report.needsEyes.map((entry) => entry.what), ...report.watch])
      console.error(`  saw: ${line}`);
    return 1;
  }
  console.log(
    `referee-edits: ${plural(report.loosens, "loosening")}, ${plural(report.tightens, "tightening")}; ${report.loosens > 0 ? "named and reviewed" : "nothing to answer for"}`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
