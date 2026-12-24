import process from "node:process";
import { pathToFileURL } from "node:url";
import { commentLines, decisionIds } from "./check-comments.mjs";
import { compareCounts, diffCounts } from "./diff-counts.mjs";

/**
 * Code meets the rule it is held to, so a change adds no excuse from one, whichever tool reads it.
 *
 * An excuse passes only on a line that names the H- decision allowing it. A split or a move
 * carries the excuses it already had.
 *
 * @guard excuses
 * @rule comments
 */

const HELD = /^(?:src|e2e|scripts|infra|workers)\/.+\.(?:[cm]?[jt]sx?|css)$/;
const WORKFLOW = /^\.github\/.+\.yml$/;
const NOT_HELD = [/^scripts\/.*\.test\.mjs$/, /^scripts\/mutation\/fixtures\//];
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

const EXCUSE =
  /^\s*\*?\s*(?:(?!no-shop-ok)[a-z]+(?:-[a-z]+)*-ok\b|biome-ignore(?!-end)\b|@ts-(?:ignore|expect-error|nocheck)\b|diveday:allow-|i18n-exempt|eslint-disable|prettier-ignore|(?:v8|c8|istanbul) ignore\b|Stryker disable\b)/;
const REFUSED_BY_TYPES = /^\s*\*?\s*@ts-expect-error\b/;
const DECISION = /\bH-(\d{8}-[a-z0-9]+(?:-[a-z0-9]+)+)\b/g;

export function isHeld(file) {
  return (HELD.test(file) || WORKFLOW.test(file)) && !NOT_HELD.some((re) => re.test(file));
}

const hashComments = (source) =>
  source.split("\n").flatMap((line) => /(?:^|\s)#(.*)$/.exec(line)?.[1] ?? []);

/** In a test, `@ts-expect-error` asserts that the type refuses the line below. */
export function countExcuses(source, file, decisions) {
  const comments = WORKFLOW.test(file) ? hashComments(source) : commentLines(source);
  return comments.filter((text) => {
    if (!EXCUSE.test(text)) return false;
    if (TEST_FILE.test(file) && REFUSED_BY_TYPES.test(text)) return false;
    return ![...text.matchAll(DECISION)].some(([, id]) => decisions.has(id));
  }).length;
}

const RULE = {
  guard: "excuses",
  noun: "excuses from a rule",
  fix: "Do what the rule asks: split the function, type the value, write the test, delete the branch nothing reaches. Hard is not a reason. If it truly cannot be done, ask Aaron; the excuse then names the H- decision that allows it.",
  rule: ".claude/rules/comments.md",
};

export function compareExcuses(changes) {
  return compareCounts(changes, RULE);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const decisions = decisionIds();
  process.exit(
    diffCounts({
      ...RULE,
      held: isHeld,
      count: (source, file) => countExcuses(source, file, decisions),
    }),
  );
}
