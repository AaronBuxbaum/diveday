import { readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { compareCounts, diffCounts } from "./diff-counts.mjs";

/**
 * Code under `src`, `e2e` and `scripts` (tests left out) says it in code, so a change may not add comment lines.
 *
 * Comments were 23% of `src`. Every agent that opens a file pays to read them, and a comment
 * that justifies a workaround makes the next agent copy the workaround. The rule is
 * `.claude/rules/comments.md`. This guard diffs the branch against its merge base with the
 * trunk: a file's counted comment lines may not rise, and neither may the total across the
 * diff, so a split or a move carries its comments along but nothing new is written. A line is
 * not counted when it is a tool directive (`biome-ignore`, `@ts-expect-error`, a reasoned
 * `<tag>-ok:` in a file its guard reads) or cites the id of an ADR or H- decision that exists, the one-line pointer to a constraint code cannot express.
 * The issue numbers, dates, review citations and names inside the comments of a changed file
 * under `src`, `e2e` or `scripts` may not rise either: history belongs to the commit. Nor may the
 * `biome-ignore` lines under `src` and `e2e`: an exemption is a name the rule reads, not a note.
 *
 * Comments are found line by line, not parsed: a `//` inside a string after a space is misread
 * as a comment, on both sides of the diff alike.
 *
 * @guard comments
 * @rule comments
 */

/** Source roots held; content data is prose and is left out. */
export const COMMENT_ROOTS = ["src", "e2e", "scripts"];
const SOURCE_FILE = /\.(?:ts|tsx|mjs|js)$/;
const SKIPPED = [/^src\/content\//, /^scripts\/.*\.test\.mjs$/];

const DIRECTIVE =
  /^\s*\*?\s*(?:biome-ignore|@ts-expect-error|@ts-ignore|@vitest-environment|@jsxImportSource|prettier-ignore|v8 ignore|c8 ignore|webpack[A-Z]\w*:|[#@]__PURE__|i18n-exempt(?:-file)?:\s*\S)/;
const REGISTRATION = /^\s*\*?\s*@(?:(?:guard|rule)\s+[\w-]+\s*$|guard-off\s+\S)/;
const REGISTERED = /^scripts\/check-[\w-]+\.mjs$/;
const EXCEPTION_TAG = /^\s*\*?\s*([a-z]+(?:-[a-z]+)*)-ok:\s*\S/;
const HELD_BY_TEST_GUARDS = /^src\/.+\.test\.[cm]?[jt]sx?$/;
const HELD_BY_PRODUCT_GUARDS = /^src\/(?!.*\.test\.)/;

const FILES_EACH_TAGS_GUARD_READS = {
  effect: /^src\/(?:app|features)\/(?!.*\.test\.)/,
  "copy-type": /^src\/(?:app|components|features)\/(?!.*\.test\.)/,
  length: HELD_BY_PRODUCT_GUARDS,
  state: HELD_BY_PRODUCT_GUARDS,
  voice: HELD_BY_PRODUCT_GUARDS,
  "file-length": /^(?:src|e2e|scripts)\//,
  "source-read": HELD_BY_TEST_GUARDS,
  "db-mock": HELD_BY_TEST_GUARDS,
  "db-client-mock": HELD_BY_TEST_GUARDS,
  "no-shop": HELD_BY_PRODUCT_GUARDS,
  "caller-checked": HELD_BY_PRODUCT_GUARDS,
  "harness-mock": HELD_BY_TEST_GUARDS,
};
const SLASH_COMMENT_DRILL_EXCUSE = /^\s*mutation-ok:\s*\S.{6,}\S\s*$/;
const LINT_IGNORE = /^\s*\*?\s*biome-ignore(?!-end)\b/;
const DECISION = /\b20\d{6}-[a-z0-9]+(?:-[a-z0-9]+)+\b/g;
const DECISION_DIRS = ["docs/architecture/decisions", "docs/product/human-decisions"];
const ISSUE = /(?<![\w&/])#\d{2,6}\b|\bissues?\s+\d{2,6}\b/gi;
const DATE = /(?<![\w-])20\d\d-[01]\d-[0-3]\d(?![\w])/g;
const REVIEW =
  /\breview\s+20\d{6}\b|\b(?:review|audit|loop|pass)\b[^\n]{0,60}?\b(?:items?|findings?|rows?)\s+[A-Z]?\d+\b|\btasks?\s+\d+\b|\bAaron\b/gi;

/** The ids of the ADRs and H- decisions on disk, without the `H-` prefix. */
export function decisionIds(root = process.cwd()) {
  const ids = new Set();
  for (const dir of DECISION_DIRS) {
    let names = [];
    try {
      names = readdirSync(path.join(root, dir));
    } catch {
      names = [];
    }
    for (const name of names) ids.add(name.replace(/\.md$/, "").replace(/^H-/, ""));
  }
  return ids;
}

/**
 * The comment text of a source file, one string per comment line, in order.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function commentLines(source) {
  return comments(source).map(({ text }) => text);
}

function comments(source) {
  const out = [];
  let inBlock = false;
  for (const line of source.split("\n")) {
    let rest = line;
    while (rest.length > 0) {
      if (inBlock) {
        const close = rest.indexOf("*/");
        if (close === -1) {
          out.push({ text: rest, slashes: false });
          rest = "";
        } else {
          out.push({ text: rest.slice(0, close), slashes: false });
          rest = rest.slice(close + 2);
          inBlock = false;
        }
        continue;
      }
      const block = rest.search(/(?:^|[\s{(;,])\/\*/);
      const lineComment = rest.search(/(?:^|[\s;,)}])\/\/(?!\/)/);
      if (block === -1 && lineComment === -1) break;
      if (lineComment !== -1 && (block === -1 || lineComment < block)) {
        out.push({ text: rest.slice(rest.indexOf("//", lineComment) + 2), slashes: true });
        break;
      }
      rest = rest.slice(rest.indexOf("/*", block) + 2);
      inBlock = true;
    }
  }
  return out;
}

const registersAGuard = (file, text) => REGISTERED.test(file) && REGISTRATION.test(text);

const tagsAnException = (file, text) =>
  FILES_EACH_TAGS_GUARD_READS[EXCEPTION_TAG.exec(text)?.[1]]?.test(file) ?? false;

/**
 * How many comment lines of a source count against the rule.
 *
 * @param {string} source
 * @param {Set<string>} decisions the ids a line may cite to go uncounted
 */
export function countComments(source, decisions, file) {
  let count = 0;
  for (const { text, slashes } of comments(source)) {
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (DIRECTIVE.test(text) || registersAGuard(file, text) || tagsAnException(file, text))
      continue;
    if (slashes && SLASH_COMMENT_DRILL_EXCUSE.test(text)) continue;
    if ((text.match(DECISION) ?? []).some((id) => decisions.has(id))) continue;
    count += 1;
  }
  return count;
}

/** How many comment lines of a source switch a lint rule off. */
export function countLintIgnores(source) {
  return commentLines(source).filter((text) => LINT_IGNORE.test(text)).length;
}

/** How many history markers a source file's comments carry. */
export function countHistoryMarkers(source) {
  let count = 0;
  for (const text of commentLines(source)) {
    count += (text.match(ISSUE) ?? []).length;
    count += (text.match(DATE) ?? []).length;
    count += (text.match(REVIEW) ?? []).length;
  }
  return count;
}

/** Whether the history rule holds this path. */
export function holdsHistory(file) {
  return isHeld(file) || (file.startsWith("scripts/") && SOURCE_FILE.test(file));
}

/** Whether the guard holds this path. */
export function isHeld(file) {
  return (
    COMMENT_ROOTS.some((root) => file.startsWith(`${root}/`)) &&
    SOURCE_FILE.test(file) &&
    !SKIPPED.some((pattern) => pattern.test(file))
  );
}

const RULE = {
  guard: "comments",
  noun: "comment lines",
  fix: "Say it in code: rename, extract a named function or constant, or let a type carry it. A constraint code cannot express is one line citing its ADR or H- id.",
  rule: ".claude/rules/comments.md",
};

/** @param {{ file: string, before: number, after: number, added: boolean }[]} changes */
export function compareComments(changes) {
  return compareCounts(changes, RULE);
}

const HISTORY = {
  guard: "comments",
  noun: "issue numbers, dates, review citations or names in comments",
  fix: "The commit and the pull request carry who, when and which issue. Say the reason that still holds, or cite the ADR or H- id.",
  rule: ".claude/rules/comments.md",
};

/** @param {{ file: string, before: number, after: number, added: boolean }[]} changes */
export function compareHistory(changes) {
  return compareCounts(changes, HISTORY);
}

const IGNORES = {
  guard: "comments",
  noun: "biome-ignore lines",
  fix: "Do what the rule asks, or spell the exemption with the name the rule reads: `unshownOrder` for an order nobody is shown, `byPlace` or `placeholders` for rows whose place is their only identity.",
  rule: ".claude/rules/comments.md",
};

/** @param {{ file: string, before: number, after: number, added: boolean }[]} changes */
export function compareLintIgnores(changes) {
  return compareCounts(changes, IGNORES);
}

function main() {
  const decisions = decisionIds();
  const lines = diffCounts({
    ...RULE,
    held: isHeld,
    count: (source, file) => countComments(source, decisions, file),
  });
  const history = diffCounts({ ...HISTORY, held: holdsHistory, count: countHistoryMarkers });
  const ignores = diffCounts({ ...IGNORES, held: isHeld, count: countLintIgnores });
  return lines || history || ignores;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
