import { access, glob, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { OPEN_ONLY_LABELS, tracker } from "./tracker.mjs";

/**
 * The agent follow-up register is a GitHub issue tracker: every follow-up is an issue labelled
 * `needs-triage` (docs/agents/issue-tracker.md, "Filing a follow-up"), and this check enforces
 * the mechanical half of "actionable cold": the required metadata, real prose in each section,
 * and a prompt that names real files. It cannot judge whether the prompt is good.
 *
 * The open count is enforced at `INBOX_CEILING`: above it the scheduled run fails and the
 * filing door (`scripts/file-follow-up.mjs`) refuses to add. Age is not enforced; `pnpm gates`
 * reports it.
 *
 * `waiting-on-external` needs a `**Waiting on:**` line naming the event and how to check it;
 * `parked` needs a `**Parked:**` line saying what would un-park it. Both sit beside `needs-triage`.
 *
 * This is the one guard that makes a network call (`scripts/tracker.mjs`, over `gh api`), so it
 * is not in `pnpm check:repo`: it runs on a schedule (.github/workflows/follow-ups.yml) and as
 * `pnpm check:follow-ups`. A `gh` call that cannot complete prints a warning and exits
 * `SKIPPED_EXIT`; one that completes with malformed content fails.
 *
 * @guard-off reads the live tracker, so it runs on a schedule (follow-ups.yml)
 */

/**
 * The exit code that means "this guard did not run", distinct from 0 (validated, clean) and 1
 * (validated, found problems); no validation path reaches it.
 */
export const SKIPPED_EXIT = 2;

export const LABEL = "needs-triage";
export const READY_LABEL = "ready-for-agent";
export const WAITING_LABEL = "waiting-on-external";
export const PARKED_LABEL = "parked";
/** Where a `**Kind:** question` goes at filing: a decision only a human can make, outside the agent inbox. */
export const QUESTION_LABEL = "ready-for-human";
/** An idea nobody has committed to: kept out of the `needs-triage` inbox and every ready-for-* sweep until a human promotes it. */
export const IDEA_LABEL = "idea";

/** Open `needs-triage` issues above this fail the scheduled run. */
export const INBOX_CEILING = 40;

/** The failure line when the inbox is over the ceiling, or null. */
export function inboxProblem(openCount, ceiling = INBOX_CEILING) {
  if (openCount <= ceiling) return null;
  return `${openCount} issues are open under label:${LABEL}, over the ceiling of ${ceiling}: triage before anything files more (docs/agents/triage-routine.md runs it daily; the triage skill is the how). A follow-up filed into a queue nobody reads is not memory.`;
}

/** Words that carry no subject: dropped before two titles are compared. */
const TITLE_STOPWORDS = new Set(
  "a an the of to for in on at and or with from by is are be it its as that this when so".split(
    " ",
  ),
);

/** Imperative openings ("Add …", "Fix …"): the same item is often filed under two of them. */
const LEADING_VERBS = new Set(
  "add fix make remove refuse move use run file write update delete drop rename replace show let stop keep check test document wire teach give split extract cover support handle guard record name read".split(
    " ",
  ),
);

/**
 * A title's subject words: lowercased, punctuation dropped, a leading imperative verb and the
 * stopwords removed.
 */
export function titleWords(title) {
  const words = String(title ?? "")
    .toLowerCase()
    .replace(/[‘’`'"]/g, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length > 1 && LEADING_VERBS.has(words[0])) words.shift();
  return new Set(words.filter((word) => !TITLE_STOPWORDS.has(word)));
}

/** Two titles this alike (Jaccard over `titleWords`) are probably one item. */
export const DUPLICATE_SIMILARITY = 0.8;

function similarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** The open issue whose title reads most like `title`, at `DUPLICATE_SIMILARITY` or above, or null. A warning, not a refusal. */
export function nearDuplicate(title, openIssues) {
  const words = titleWords(title);
  /** @type {{ number: number, title: string } | null} */
  let best = null;
  let bestScore = 0;
  for (const issue of openIssues ?? []) {
    const score = similarity(words, titleWords(issue.title));
    if (score >= DUPLICATE_SIMILARITY && score > bestScore) {
      best = issue;
      bestScore = score;
    }
  }
  return best;
}

/** The relabels that move every open `**Kind:** question` issue in `issues` to `ready-for-human`, for anything filed around the door. */
export function questionRoutingMoves(issues) {
  return (issues ?? [])
    .filter((issue) => metadata(issue.body ?? "", "Kind")?.toLowerCase() === "question")
    .map((issue) => ({ number: issue.number, add: [QUESTION_LABEL], remove: [LABEL] }));
}

/**
 * The labels to strip from closed issues: those that only describe an open issue's queue
 * (`OPEN_ONLY_LABELS`); `Closes #n` on merge never reaches `tracker.closeIssue`. `needs-triage`
 * stays: `persona-bots.mjs` reads closed ones to know which findings a human already ended.
 */
export function closedLabelSweep(closedIssues) {
  return (closedIssues ?? [])
    .map((issue) => ({
      number: issue.number,
      remove: OPEN_ONLY_LABELS.filter((name) =>
        (issue.labels ?? []).some((label) => label.name === name),
      ),
    }))
    .filter((move) => move.remove.length > 0);
}

const VALID_KINDS = new Set(["question", "improvement", "risk", "cleanup", "half-done"]);
const VALID_EFFORTS = new Set(["S", "M", "L"]);
/** Exported so `scripts/file-follow-up.mjs` composes a body in this order. */
export const REQUIRED_SECTIONS = [
  "What I noticed",
  "Why it isn't already done",
  "Proposed change",
  "Prompt",
];
// A section this short is a placeholder, not a finding.
const MIN_SECTION_WORDS = 15;
const MIN_PROMPT_WORDS = 40;
// Every top-level directory a follow-up legitimately names: a directory allowlist, because a
// bare `package.json` gives a cold reader no anchored place to start.
const REPO_PATH = /(?:src|scripts|docs|e2e|infra|drizzle|public|\.github)\/[\w./[\]@-]+/;
const PLACEHOLDERS = ["short-slug", "YYYY-MM-DD", "TODO", "TBD", "src/lib/example.ts"];
// Either word order counts. Tested against the prompt with whitespace collapsed, because a
// line wrap splits the two halves and `[^.\n]` refuses to cross it; allowing `\n` in the gap
// would let the halves sit in different paragraphs.
const CLOSES_ITSELF =
  /clos(?:e|es|ed|ing)\b[^.\n]{0,30}\bthis issue\b|\bthis issue\b[^.\n]{0,30}\bclos(?:e|es|ed|ing)\b/i;

/** One line, for a test that must not be defeated by where a sentence happens to wrap. */
const unwrapped = (text) => text.replace(/\s+/g, " ");

const straight = (text) => text.replace(/[‘’]/g, "'");
/** Escaped so a heading with a regex character cannot break the anchor. */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (text) => text.split(/\s+/).filter(Boolean).length;

/** A backticked token is a path only when it carries a `/`, so a bare message-bundle key is not one. */
function looksLikeAPath(token) {
  return token.includes("/");
}

/** A trailing `:2673` names a line; dropped for the existence check. */
function withoutLineSuffix(token) {
  return token.replace(/:\d+(?::\d+)?$/, "");
}

/** A token carrying any of these is a pattern to expand, not a filename to look up. */
const GLOB_CHARS = /[*?[\]{}]/;
/** The same set, for naming the characters that made a token a pattern. */
const GLOB_CHARS_GLOBAL = /[*?[\]{}]/g;

/**
 * Does this `**Touches:**` token name something in the tree? A plain token is a literal
 * `access()`; a token with a glob character is expanded and one match is enough (an entry may
 * star the locale segment). `src/**` therefore satisfies the line.
 *
 * Two bounds limit the expansion's blast radius. A pattern that escapes the checkout is
 * refused, so an issue body cannot make `check:repo` a file-existence oracle. A pattern that
 * matches nothing forces a full walk, so the big directories are skipped and the walk has a
 * deadline.
 *
 * A walk that runs out of time answers `"timeout"`, not `true`: the guard reading a filed issue
 * accepts it (a slow filesystem must not redden another branch), while the filing door refuses
 * (publishing is permanent).
 */
const GLOB_WALK_BUDGET_MS = 2_000;
const GLOB_SKIPPED = ["node_modules", ".git", ".next", ".pglite", "test-results"];

export async function touchedPathExists(root, token) {
  // Containment first, for both lookups: a token that leaves the checkout is refused whatever its shape.
  if (path.isAbsolute(token) || token.split("/").includes("..")) return false;

  // The literal lookup runs for every token: to a glob, a route's `[shopSlug]` is a character
  // class, never that directory. A real pattern costs one `access()` and falls through.
  try {
    await access(path.join(root, token));
    return true;
  } catch {}
  if (!GLOB_CHARS.test(token)) return false;
  const deadline = Date.now() + GLOB_WALK_BUDGET_MS;
  for await (const match of glob(token, {
    cwd: root,
    exclude: (name) => GLOB_SKIPPED.includes(name),
  })) {
    if (match) return true;
    if (Date.now() > deadline) return TOUCHED_TIMEOUT;
  }
  return Date.now() > deadline ? TOUCHED_TIMEOUT : false;
}

/** What `touchedPathExists` answers when it ran out of budget: neither "it exists" nor "it does not". */
export const TOUCHED_TIMEOUT = "timeout";

/** The reading for a guard checking an already-filed issue: accept. */
export function touchedPathAccepted(outcome) {
  return outcome === true || outcome === TOUCHED_TIMEOUT;
}

/** The sentence for a `Touches:` token that resolved to nothing, saying which kind. */
export function unverifiedTouchedProblem(token) {
  return `**Touches:** “${token}” could not be checked — expanding it ran past the ${GLOB_WALK_BUDGET_MS}ms budget. Name the paths, or narrow the pattern: this body is about to go on a public tracker and an unchecked path fails \`check:follow-ups\` inside every open pull request once it is there.`;
}

export function missingTouchedProblem(token) {
  if (GLOB_CHARS.test(token) && (path.isAbsolute(token) || token.split("/").includes("..")))
    return `**Touches:** “${token}” points outside the checkout — name a path relative to the repository root.`;
  // Name the character that made it a pattern: "matched no files" reads as a typo.
  const metacharacters = [...new Set(token.match(GLOB_CHARS_GLOBAL) ?? [])];
  const detail =
    metacharacters.length > 0
      ? ` It is also a pattern — ${metacharacters.map((character) => `“${character}”`).join(", ")} ${metacharacters.length === 1 ? "is a glob character" : "are glob characters"} — and expanding it matched no files either. A bracketed route segment resolves when the file is on disk under exactly that spelling, so this one is not.`
      : "";
  return `**Touches:** path “${token}” does not exist — name where the work lives today. A file only your own unmerged branch adds is not that: this resolves against the working tree, so it reddens every other session's \`pnpm check\` until you merge. List paths that exist on main and name the arriving ones in prose instead.${detail}`;
}

/** One `**Label:** …` line with its indented continuation lines, up to the next bullet or blank line, joined with a space. */
function metadata(contents, label) {
  const match = contents.match(new RegExp(`^\\*\\*${label}:\\*\\*\\s*(.+(?:\\n[ \\t]+.+)*)$`, "m"));
  return match?.[1].replace(/\s*\n[ \t]+/g, " ").trim() ?? null;
}

/** Body of one `## Heading` section, up to the next heading of any level. Anchored to a line start, so prose quoting a heading name is not read as one. */
function section(contents, heading) {
  const normalized = straight(contents);
  const anchored = new RegExp(`^\\#\\# ${escapeRegExp(straight(heading))}\\s*$`, "m");
  const start = normalized.search(anchored);
  if (start === -1) return null;
  const afterHeading = normalized.indexOf("\n", start);
  if (afterHeading === -1) return "";
  const rest = normalized.slice(afterHeading);
  const next = rest.search(/\n#{1,6} /);
  return next === -1 ? rest : rest.slice(0, next);
}

function fencedBlocks(body) {
  return [...body.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1]);
}

/**
 * @param issue `{ number, title, body }` from `tracker().listIssues()`
 * @param options `waiting: true` for an issue also carrying `waiting-on-external`, which
 *   demands a **Waiting on:** line instead of the ordinary flow; `parked: true` for one also
 *   carrying `parked`, which demands a **Parked:** line
 * @returns `problems` (human-readable; empty means valid) and the `touched` paths the
 *   caller checks against disk
 */
export function findIssueProblems(issue, { waiting = false, parked = false } = {}) {
  const problems = [];
  const say = (message) => problems.push(`#${issue.number} “${issue.title}”: ${message}`);
  const contents = straight(issue.body ?? "");

  if (words(issue.title) < 3) {
    say("the title should say what should happen, not just name an area");
  }

  if (waiting) {
    const waitingOn = metadata(contents, "Waiting on");
    if (!waitingOn) {
      say(
        `a ${WAITING_LABEL} issue needs a **Waiting on:** line naming the event that unblocks it and how to check whether it has happened`,
      );
    } else if (words(waitingOn) < 8) {
      say(
        "**Waiting on:** is too short to check cold — name the event *and* where a reader would look for it (a changelog, an issue, a dashboard)",
      );
    }
  }
  if (parked) {
    const parkedNote = metadata(contents, "Parked");
    if (!parkedNote)
      say(`a ${PARKED_LABEL} issue needs a **Parked:** line saying what would un-park it`);
  }

  const kind = metadata(contents, "Kind");
  if (!kind || !VALID_KINDS.has(kind)) {
    say(`**Kind:** must be one of ${[...VALID_KINDS].join(", ")}`);
  }

  const effort = metadata(contents, "Effort");
  if (!effort || !VALID_EFFORTS.has(effort)) {
    say(`**Effort:** must be one of ${[...VALID_EFFORTS].join(", ")}`);
  }

  const touches = metadata(contents, "Touches");
  const backticked = touches ? [...touches.matchAll(/`([^`]+)`/g)].map((match) => match[1]) : [];
  const touched = backticked.filter(looksLikeAPath).map(withoutLineSuffix);
  if (!touches || touched.length === 0) {
    say("**Touches:** must list at least one backticked path this work would touch");
  }

  for (const name of REQUIRED_SECTIONS) {
    const body = section(contents, name);
    if (body === null) {
      say(`missing section “${name}”`);
      continue;
    }
    if (name === "Prompt") continue;
    if (words(body) < MIN_SECTION_WORDS) {
      say(`section “${name}” is a placeholder — write it for a reader with no context`);
    }
  }

  const promptSection = section(contents, "Prompt");
  if (promptSection !== null) {
    const blocks = fencedBlocks(promptSection);
    if (blocks.length === 0) {
      say("the Prompt section needs a fenced code block holding the prompt to paste");
    } else {
      const prompt = blocks.join("\n");
      if (words(prompt) < MIN_PROMPT_WORDS) {
        say(
          `the prompt is ${words(prompt)} words — too short to brief a session that has none of your context (needs ${MIN_PROMPT_WORDS}+)`,
        );
      }
      if (!REPO_PATH.test(prompt)) {
        say("the prompt names no repo path — say which files to read and change");
      }
      if (!CLOSES_ITSELF.test(unwrapped(prompt))) {
        say(
          'the prompt must tell the session to close this issue when the work lands (e.g. "close this issue")',
        );
      }
    }
  }

  for (const placeholder of PLACEHOLDERS) {
    if (contents.includes(placeholder)) say(`unfilled template text: “${placeholder}”`);
  }

  return { problems, touched };
}

/** Issues carrying `label`, read through `scripts/tracker.mjs`. Returns `null` (never throws) when GitHub cannot answer, so callers fail open. `what` names the caller in the warning; `comments: true` also reads each issue's comments; `state` defaults to `open`. */
export function listIssuesByLabel(_root, { label, what, state = "open", comments = false }) {
  try {
    return tracker().listIssues({ label, state, comments });
  } catch (error) {
    console.warn(
      `${what}: could not read label:${label} from GitHub — skipping. ${error.message ?? ""}`.trim(),
    );
    return null;
  }
}

/** The follow-up inbox: every open `needs-triage` issue, with the body the content check reads. */
export function listOpenFollowUps(root) {
  return listIssuesByLabel(root, { label: LABEL, what: "follow-ups" });
}

/**
 * The `**Touches:**` problems of an issue that has left the inbox: the format check stops
 * applying once triage rewrites a body, but a missing path still sends the next session to
 * read nothing. An issue with no `**Touches:**` line is left alone.
 */
export async function readyIssueProblems(root, issue) {
  const touches = metadata(straight(issue.body ?? ""), "Touches");
  if (!touches) return [];
  const problems = [];
  for (const match of touches.matchAll(/`([^`]+)`/g)) {
    if (!looksLikeAPath(match[1])) continue;
    const token = withoutLineSuffix(match[1]);
    if (touchedPathAccepted(await touchedPathExists(root, token))) continue;
    problems.push(`#${issue.number} “${issue.title}”: ${missingTouchedProblem(token)}`);
  }
  return problems;
}

/**
 * Pre-flight for one drafted body, before it becomes an issue: the same `findIssueProblems`
 * rules and messages, runnable where `gh` is absent. `**Touches:**` paths resolve against this
 * working tree and an unresolved one is fatal, as in the whole-tracker scan; a draft naming a
 * path its branch adds passes `--allow-unresolved-touches`. No local check can say whether the
 * path will exist in other sessions' trees before the branch merges.
 */
async function checkDraft(bodyPath, title, { allowUnresolvedTouches = false } = {}) {
  let body;
  try {
    body = await readFile(path.resolve(process.cwd(), bodyPath), "utf8");
  } catch (error) {
    console.error(`follow-ups: could not read ${bodyPath} — ${error.message}`);
    process.exit(1);
  }
  // A title under three words is its own finding, so a missing one gets a long enough placeholder.
  const { problems, touched } = findIssueProblems({
    number: 0,
    title: title ?? "draft follow-up title placeholder",
    body,
  });
  const missing = [];
  for (const item of touched) {
    if (touchedPathAccepted(await touchedPathExists(process.cwd(), item))) continue;
    missing.push(item);
  }
  // The scan's own sentence, from the same function, so the pre-flight cannot drift from it.
  const findings = [
    ...problems.map((item) => item.replace(/^#0 “[^”]*”: /, "")),
    ...(allowUnresolvedTouches ? [] : missing.map((item) => missingTouchedProblem(item))),
  ];
  if (findings.length > 0) {
    console.error(
      `Draft follow-up (${bodyPath}):\n${findings.map((item) => `- ${item}`).join("\n")}`,
    );
    console.error(
      "Fix these before filing: a malformed issue fails the scheduled `check:follow-ups` run for everyone, not just you. See docs/agents/issue-tracker.md's Filing a follow-up section.",
    );
    if (missing.length > 0) {
      console.error(
        "If your branch genuinely adds a path above, name it in prose instead — or re-run with `--allow-unresolved-touches` to accept it as a warning, knowing it reddens every other session's `pnpm check` until your branch merges.",
      );
    }
    process.exit(1);
  }
  // Asked for explicitly, so it warns; the cost lands on branches that did not choose it.
  if (missing.length > 0) {
    console.warn(
      `follow-ups: ${bodyPath} names ${missing.length} path(s) not on disk here, accepted because you passed --allow-unresolved-touches:\n${missing
        .map((item) => `- ${missingTouchedProblem(item)}`)
        .join("\n")}`,
    );
  }
  console.log(`follow-ups: ${bodyPath} is a valid follow-up body`);
}

/**
 * `--body <path>`, an optional `--title <text>`, an optional `--allow-unresolved-touches`, and
 * nothing else: a mistyped flag must not quietly validate the wrong thing, so anything
 * unrecognised, repeated or positional is an error. `present` is separate from `value` so
 * `--body --title x` reports a missing path. Returns `{ error }` instead of exiting.
 */
const DRAFT_SWITCHES = new Set(["--allow-unresolved-touches"]);

export function parseDraftArgs(argv) {
  const flags = { "--body": undefined, "--title": undefined };
  const switches = { "--allow-unresolved-touches": false };
  const seen = new Set();
  for (let at = 0; at < argv.length; at += 1) {
    const name = argv[at];
    if (!(name in flags) && !DRAFT_SWITCHES.has(name)) {
      return {
        error: `follow-ups: unrecognised argument \`${name}\` — only --body <path>, --title <text> and --allow-unresolved-touches`,
      };
    }
    if (seen.has(name)) return { error: `follow-ups: ${name} given twice` };
    seen.add(name);
    if (DRAFT_SWITCHES.has(name)) {
      switches[name] = true;
      continue;
    }
    const value = argv[at + 1];
    if (value === undefined || value in flags || DRAFT_SWITCHES.has(value)) {
      return {
        error:
          name === "--body"
            ? "follow-ups: --body needs a path to the drafted issue body"
            : "follow-ups: --title needs the title you intend to file",
      };
    }
    flags[name] = value;
    at += 1;
  }
  return {
    body: flags["--body"],
    title: flags["--title"],
    allowUnresolvedTouches: switches["--allow-unresolved-touches"],
  };
}

/**
 * `--apply-routing` and `--sweep-closed`: the two relabelling passes, each printing one line per
 * issue it moves. `--dry-run` prints the requests and sends nothing. Exit 0 when every relabel
 * landed, 1 when one failed, `SKIPPED_EXIT` when the tracker could not be read.
 */
function relabel(mode, { dryRun }) {
  const github = tracker();
  let moves;
  try {
    if (mode === "--apply-routing") {
      moves = questionRoutingMoves(github.listIssues({ label: LABEL, limit: 1000 }));
    } else {
      const closed = new Map();
      for (const label of OPEN_ONLY_LABELS) {
        for (const issue of github.listIssues({ label, state: "closed", limit: 1000 })) {
          closed.set(issue.number, issue);
        }
      }
      moves = closedLabelSweep([...closed.values()]);
    }
  } catch (error) {
    console.warn(`follow-ups ${mode}: could not read the tracker — skipping. ${error.message}`);
    return SKIPPED_EXIT;
  }
  let failed = 0;
  for (const move of moves) {
    try {
      github.editLabels(move.number, { add: move.add ?? [], remove: move.remove }, { dryRun });
      console.log(
        `#${move.number}: ${[...(move.add ?? []).map((name) => `+${name}`), ...move.remove.map((name) => `-${name}`)].join(" ")}`,
      );
    } catch (error) {
      failed += 1;
      console.error(`#${move.number}: relabel failed — ${error.message}`);
    }
  }
  const what =
    mode === "--apply-routing" ? "questions moved to ready-for-human" : "closed issues swept";
  console.log(`follow-ups ${mode}: ${moves.length - failed} ${what}${dryRun ? " (dry run)" : ""}`);
  return failed > 0 ? 1 : 0;
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.find((arg) => arg === "--apply-routing" || arg === "--sweep-closed");
  if (mode) {
    const rest = args.filter((arg) => arg !== mode && arg !== "--dry-run");
    if (rest.length > 0) {
      console.error(`follow-ups: ${mode} takes only --dry-run, not ${rest.join(" ")}`);
      process.exit(1);
    }
    process.exit(relabel(mode, { dryRun: args.includes("--dry-run") }));
  }
  if (args.length > 0) {
    const { error, body, title, allowUnresolvedTouches } = parseDraftArgs(args);
    if (error) {
      console.error(error);
      process.exit(1);
    }
    if (body === undefined) {
      console.error(
        "follow-ups: --title and --allow-unresolved-touches are only meaningful beside a --body <path>",
      );
      process.exit(1);
    }
    await checkDraft(body, title, { allowUnresolvedTouches });
    return;
  }

  const root = process.cwd();
  const issues = listOpenFollowUps(root);
  const ready = listIssuesByLabel(root, { label: READY_LABEL, what: "ready-for-agent" });
  // Fail open; `listIssuesByLabel` already printed the reason.
  if (issues === null || ready === null) {
    process.exit(SKIPPED_EXIT);
  }

  const problems = [];
  for (const issue of issues) {
    const labelNames = new Set((issue.labels ?? []).map((label) => label.name));
    const result = findIssueProblems(issue, {
      waiting: labelNames.has(WAITING_LABEL),
      parked: labelNames.has(PARKED_LABEL),
    });
    problems.push(...result.problems);
    for (const touched of result.touched) {
      if (touchedPathAccepted(await touchedPathExists(root, touched))) continue;
      problems.push(`#${issue.number} “${issue.title}”: ${missingTouchedProblem(touched)}`);
    }
  }

  for (const issue of ready) problems.push(...(await readyIssueProblems(root, issue)));

  const overfull = inboxProblem(issues.length);
  if (overfull) problems.push(overfull);

  if (problems.length > 0) {
    console.error(
      `Follow-up issues (label:${LABEL}, and **Touches:** under label:${READY_LABEL}):\n${problems.map((item) => `- ${item}`).join("\n")}`,
    );
    console.error(
      "Each entry is a task a human runs cold, months later — see docs/agents/issue-tracker.md's Filing a follow-up section.",
    );
    // These are problems in the tracker, not in any branch.
    console.error(
      "These are tracker problems, not branch problems: edit the issues named above. Nothing in any branch caused them. File through `node scripts/file-follow-up.mjs` — it composes the body and refuses to file when it would not pass — or draft a body to a file and run `node scripts/check-follow-ups.mjs --body <path>` before filing, to avoid adding to this.",
    );
    process.exit(1);
  }

  const waitingCount = issues.filter((issue) =>
    (issue.labels ?? []).some((label) => label.name === WAITING_LABEL),
  ).length;
  console.log(
    `follow-ups: ${issues.length} open under label:${LABEL} (${waitingCount} waiting on somebody else); every **Touches:** path resolves under label:${READY_LABEL} (${ready.length})`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

// Exported so gate-freshness.mjs can read the metadata/section grammar.
export { metadata as followUpMetadata, section as followUpSection, straight as followUpStraight };
