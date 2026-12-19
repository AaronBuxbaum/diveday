import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { COMMENT_ROOTS, countComments, decisionIds, isHeld } from "./check-comments.mjs";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

// The counted comment lines under each folder of `src`, under `e2e` and under the non-test `.mjs` files of `scripts` may only fall.

const ROOT = process.cwd();
const GUARD = "comment-total";
const SCRIPTS = "scripts";
const FIX =
  "Say it in code: rename, extract a named function or constant, or let a type carry it (.claude/rules/comments.md)";

/** Whether a file is a script the total holds: a `.mjs` under `scripts`, not a test. */
export function isHeldScript(file) {
  return file.startsWith(`${SCRIPTS}/`) && file.endsWith(".mjs") && !file.endsWith(".test.mjs");
}

/** The folder a held file's comments are totalled under: `e2e`, `scripts`, or `src/<first folder>`. */
export function folderOf(file) {
  if (file.startsWith(`${SCRIPTS}/`)) return SCRIPTS;
  const [root, next, ...rest] = file.split("/");
  return root === "src" && rest.length > 0 ? `${root}/${next}` : root;
}

/** @param {{ file: string, count: number }[]} files */
export function totalsByFolder(files) {
  const totals = {};
  for (const { file, count } of files) {
    if (count === 0) continue;
    const folder = folderOf(file);
    totals[folder] = (totals[folder] ?? 0) + count;
  }
  return totals;
}

export function compareTotals(totals, allowed) {
  return Object.entries(totals)
    .filter(([folder, total]) => total > (allowed[folder] ?? 0))
    .map(
      ([folder, total]) =>
        `${folder}: ${total} comment lines, ${allowed[folder] ?? 0} allowed. ${FIX}.`,
    );
}

async function countAll() {
  const decisions = decisionIds(ROOT);
  const counted = [];
  for (const [root, held] of [...COMMENT_ROOTS.map((r) => [r, isHeld]), [SCRIPTS, isHeldScript]]) {
    const files = await filesUnder(
      root,
      (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
      (relative) => held(relative.split(path.sep).join("/")),
    );
    for (const found of files) {
      const file = found.split(path.sep).join("/");
      counted.push({
        file,
        count: countComments(await readFile(path.join(ROOT, file), "utf8"), decisions),
      });
    }
  }
  return totalsByFolder(counted);
}

async function main() {
  const totals = await countAll();
  const sum = Object.values(totals).reduce((a, b) => a + b, 0);
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts: totals,
        allowed: baseline,
        exists,
        note: "Counted comment lines under each folder of src, under e2e and in the non-test .mjs files of scripts. Written by `node scripts/check-comment-total.mjs --write`. Each number may only go down; see scripts/check-comment-total.mjs.",
        refusal: FIX,
        absorb,
        summary: () => `${sum} comment lines under ${[...COMMENT_ROOTS, SCRIPTS].join(", ")}`,
      }),
    );
  }
  const problems = compareTotals(totals, baseline);
  if (problems.length > 0) {
    console.error(`comment-total:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`comment-total: ${sum} comment lines, no folder above its allowance`);
}

if (import.meta.main) await main();
