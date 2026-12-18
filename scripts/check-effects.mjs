import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";
import { bankCounts, ratchetFlags, readCounts } from "./ratchet.mjs";

/**
 * Product code under `src/app` and `src/features` has no more effect or timer calls than it banked.
 *
 * An effect or a timer in a page is how a clash between two pieces of state gets patched in
 * place of fixed, and each one left standing is copied by the next agent. Shared hooks under
 * `src/components` and `src/lib` are where one may live, named for what it does. Each file's
 * count of `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame`
 * and `requestIdleCallback` calls is banked in `scripts/ratchets.json`: a count may fall and
 * never rise, and a file that has none may not gain one.
 */

const ROOT = process.cwd();
const GUARD = "effects";
const ROOTS = ["src/app", "src/features"];
const CALL =
  /\b(?:useEffect|useLayoutEffect|setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)\s*\(/g;
const PRODUCT = /^src\/(?:app|features)\/.+\.tsx?$/;
const TEST = /\.test\.tsx?$|\.test-support\.ts$/;
const FIX =
  "Derive the value during render, do the work in the event handler that causes it, or read an outside store with useSyncExternalStore. Behavior that truly needs an effect or a timer is a named hook under src/components or src/lib that the page calls";

/** How many effect and timer calls a source makes. */
export function countEffects(source) {
  return [...source.matchAll(CALL)].length;
}

/** Whether the guard holds this path. */
export function isProductCode(file) {
  return PRODUCT.test(file) && !TEST.test(file);
}

/**
 * @param {Record<string, number>} counts every held file with calls
 * @param {Record<string, number>} allowed the banked counts
 */
export function compareEffects(counts, allowed) {
  return Object.entries(counts)
    .filter(([file, count]) => count > (allowed[file] ?? 0))
    .map(([file, count]) =>
      file in allowed
        ? `${file}: ${count} effect or timer calls, ${count - allowed[file]} more than the ${allowed[file]} banked. ${FIX}.`
        : `${file}: ${count} effect or timer calls in a file with none banked. ${FIX}.`,
    );
}

async function countAll() {
  const counts = {};
  for (const root of ROOTS) {
    const files = await filesUnder(
      root,
      (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
      (relative) => isProductCode(relative.split(path.sep).join("/")),
    );
    for (const found of files) {
      const file = found.split(path.sep).join("/");
      const count = countEffects(await readFile(path.join(ROOT, file), "utf8"));
      if (count > 0) counts[file] = count;
    }
  }
  return counts;
}

async function main() {
  const counts = await countAll();
  const sum = Object.values(counts).reduce((a, b) => a + b, 0);
  const { counts: baseline, exists } = await readCounts(ROOT, GUARD);
  const { write, absorb } = ratchetFlags();
  if (write || absorb !== null) {
    process.exit(
      await bankCounts({
        root: ROOT,
        guard: GUARD,
        counts,
        allowed: baseline,
        exists,
        note: "Effect and timer calls per file under src/app and src/features. Written by `node scripts/check-effects.mjs --write`. Each number may only go down; see scripts/check-effects.mjs.",
        refusal: FIX,
        absorb,
        summary: (files, total) => `${total} calls in ${files} files`,
      }),
    );
  }
  const problems = compareEffects(counts, baseline);
  if (problems.length > 0) {
    console.error(`effects:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`effects: ${sum} calls in ${Object.keys(counts).length} files, none above its bank`);
}

if (import.meta.main) await main();
