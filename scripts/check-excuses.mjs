import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { commentLines } from "./check-comments.mjs";
import { changedSources, compareCounts } from "./diff-counts.mjs";
import { holdsSettings, judgeSettings, settingsExceptions } from "./settings-excuses.mjs";

/**
 * Code meets the rule it is held to, so a change adds no excuse from one, whichever tool reads it.
 *
 * An excuse passes only on a line that names an H- decision whose own text allows that excuse. A split or a move
 * carries the excuses it already had.
 *
 * @guard excuses
 * @rule comments
 */

const HELD = /^(?:src|e2e|scripts|infra|workers|extension|native)\/.+\.(?:[cm]?[jt]sx?|css)$/;
const WORKFLOW = /^\.github\/.+\.yml$/;
const NOT_HELD = [/^scripts\/.*\.test\.mjs$/, /^scripts\/mutation\/fixtures\//];
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

const EXCUSE =
  /^\s*\*?\s*((?!no-shop-ok)[a-z]+(?:-[a-z]+)*-ok\b|biome-ignore(?:-all|-start)?(?!-end)(?:\s+[\w/]+)?|@ts-(?:ignore|expect-error|nocheck)\b|diveday:allow-[a-z0-9-]+|i18n-exempt|(?:es|ox)lint-disable|prettier-ignore|(?:v8|c8|istanbul) ignore\b|Stryker disable\b)/;
const DECISION = /\bH-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)+\b/g;
const DECISIONS = "docs/product/human-decisions";

export function isHeld(file) {
  return (HELD.test(file) || WORKFLOW.test(file)) && !NOT_HELD.some((re) => re.test(file));
}

const hashComments = (source) =>
  source.split("\n").flatMap((line) => /(?:^|\s)#(.*)$/.exec(line)?.[1] ?? []);

/** The decision's own text, or "" when no file has that id. */
function decisionText(id) {
  const file = path.join(process.cwd(), DECISIONS, `${id}.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/**
 * The kind of each excuse in a source, one entry each. In a test, `@ts-expect-error` asserts that
 * the type refuses the line below. A decision allows an excuse only by naming its kind.
 */
export function excuseKinds(source, file, readDecision = decisionText) {
  const comments = WORKFLOW.test(file) ? hashComments(source) : commentLines(source);
  return comments.flatMap((text) => {
    const kind = EXCUSE.exec(text)?.[1].replace(/\s+/g, " ");
    if (!kind || (kind === "@ts-expect-error" && TEST_FILE.test(file))) return [];
    const allowed = (text.match(DECISION) ?? []).some((id) => readDecision(id).includes(kind));
    return allowed ? [] : [kind];
  });
}

const RULE = {
  fix: "Do what the rule asks: split the function, type the value, write the test, delete the branch nothing reaches. Hard is not a reason. If it truly cannot be done, ask Aaron; the excuse then names the H- decision that allows it, and that decision names the excuse.",
  rule: ".claude/rules/comments.md",
};

/** One kind of excuse never pays for another: each is compared on its own. */
export function judgeExcuses(files) {
  const counted = files.map(({ file, before, after, added }) => ({ file, before, after, added }));
  const kinds = new Set(counted.flatMap(({ before, after }) => [...before, ...after]));
  const times = (list, kind) => list.filter((found) => found === kind).length;
  return [...kinds].toSorted().flatMap((kind) =>
    compareCounts(
      counted.map((change) => ({
        ...change,
        before: times(change.before, kind),
        after: times(change.after, kind),
      })),
      { noun: `\`${kind}\` excuses`, fix: RULE.fix },
    ),
  );
}

function someDecisionNames(file, entry) {
  return readdirSync(DECISIONS).some((name) => {
    if (!name.startsWith("H-")) return false;
    const text = readFileSync(path.join(DECISIONS, name), "utf8");
    return text.includes(file) && text.includes(entry.replace(/^!/, ""));
  });
}

function settingsProblems() {
  const diff = changedSources({ held: holdsSettings });
  const files = (diff?.files ?? []).map(({ file, from, before, after, added }) => ({
    file,
    before: settingsExceptions(before, from),
    after: settingsExceptions(after, file),
    added,
  }));
  return judgeSettings(files, someDecisionNames);
}

function main() {
  const diff = changedSources({ held: isHeld });
  if (diff === null) {
    console.log("excuses: no merge base with the trunk to diff against, nothing compared");
    return 0;
  }
  const files = diff.files.map(({ file, from, before, after, added }) => ({
    file,
    before: excuseKinds(before, from),
    after: excuseKinds(after, file),
    added,
  }));
  const problems = [...judgeExcuses(files), ...settingsProblems()];
  if (problems.length > 0) {
    console.error(`excuses violations:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    console.error(`The rule: ${RULE.rule}.`);
    return 1;
  }
  const total = (side) => files.reduce((sum, change) => sum + change[side].length, 0);
  console.log(
    `excuses: ok, none added (${total("before") - total("after")} removed) since ${diff.base.slice(0, 9)}`,
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(main());
