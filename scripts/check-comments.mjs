import process from "node:process";
import { pathToFileURL } from "node:url";
import { compareCounts, diffCounts } from "./diff-counts.mjs";

/**
 * Code under `src` and `e2e` says it in code, so a change may not add comment lines.
 *
 * Comments were 23% of `src`. Every agent that opens a file pays to read them, and a comment
 * that justifies a workaround makes the next agent copy the workaround. The rule is
 * `.claude/rules/comments.md`. This guard diffs the branch against its merge base with the
 * trunk: a file's counted comment lines may not rise, and neither may the total across the
 * diff, so a split or a move carries its comments along but nothing new is written. A line is
 * not counted when it is a tool directive (`biome-ignore`, `@ts-expect-error`) or cites an ADR
 * or H- decision id, the one-line pointer to a constraint code cannot express.
 *
 * Comments are found line by line, not parsed: a `//` inside a string after a space is misread
 * as a comment, on both sides of the diff alike.
 */

/** Source roots held; content data is prose and is left out. */
export const COMMENT_ROOTS = ["src", "e2e"];
const SOURCE_FILE = /\.(?:ts|tsx|mjs|js)$/;
const SKIPPED = [/^src\/content\//];

const DIRECTIVE =
  /^\s*\*?\s*(?:biome-ignore|@ts-expect-error|@ts-ignore|@vitest-environment|@jsxImportSource|prettier-ignore|v8 ignore|c8 ignore|webpack[A-Z]\w*:|[#@]__PURE__)/;
const DECISION = /\b20\d{6}-[a-z0-9]+(?:-[a-z0-9]+)+\b/;

/**
 * The comment text of a source file, one string per comment line, in order.
 *
 * @param {string} source
 * @returns {string[]}
 */
export function commentLines(source) {
  const out = [];
  let inBlock = false;
  for (const line of source.split("\n")) {
    let rest = line;
    while (rest.length > 0) {
      if (inBlock) {
        const close = rest.indexOf("*/");
        if (close === -1) {
          out.push(rest);
          rest = "";
        } else {
          out.push(rest.slice(0, close));
          rest = rest.slice(close + 2);
          inBlock = false;
        }
        continue;
      }
      const block = rest.search(/(?:^|[\s{(;,])\/\*/);
      const lineComment = rest.search(/(?:^|[\s;,)}])\/\/(?!\/)/);
      if (block === -1 && lineComment === -1) break;
      if (lineComment !== -1 && (block === -1 || lineComment < block)) {
        out.push(rest.slice(rest.indexOf("//", lineComment) + 2));
        break;
      }
      rest = rest.slice(rest.indexOf("/*", block) + 2);
      inBlock = true;
    }
  }
  return out;
}

/** How many comment lines of a source count against the rule. */
export function countComments(source) {
  let count = 0;
  for (const text of commentLines(source)) {
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (DIRECTIVE.test(text) || DECISION.test(text)) continue;
    count += 1;
  }
  return count;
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

function main() {
  return diffCounts({ ...RULE, held: isHeld, count: countComments });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(main());
}
