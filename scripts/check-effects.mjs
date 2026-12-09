import process from "node:process";
import { pathToFileURL } from "node:url";
import { compareCounts, diffCounts } from "./diff-counts.mjs";

/**
 * Product code under `src/app` and `src/features` adds no effect and no timer.
 *
 * An effect or a timer in a page is how a clash between two pieces of state gets patched in
 * place of fixed, and each one left standing is copied by the next agent. Shared hooks under
 * `src/components` and `src/lib` are where one may live, named for what it does. This guard
 * diffs the branch against its merge base with the trunk: a product file's count of
 * `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame` and
 * `requestIdleCallback` calls may not rise, and neither may the total across the diff.
 */

const CALL =
  /\b(?:useEffect|useLayoutEffect|setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)\s*\(/g;
const PRODUCT = /^src\/(?:app|features)\/.+\.tsx?$/;
const TEST = /\.test\.tsx?$|\.test-support\.ts$/;

/** How many effect and timer calls a source makes. */
export function countEffects(source) {
  return [...source.matchAll(CALL)].length;
}

/** Whether the guard holds this path. */
export function isProductCode(file) {
  return PRODUCT.test(file) && !TEST.test(file);
}

const RULE = {
  guard: "effects",
  noun: "effect or timer calls",
  fix: "Derive the value during render, do the work in the event handler that causes it, or read an outside store with useSyncExternalStore. Behavior that truly needs an effect or a timer is a named hook under src/components or src/lib that the page calls.",
  rule: ".claude/rules/surfaces.md",
};

/** @param {{ file: string, before: number, after: number, added: boolean }[]} changes */
export function compareEffects(changes) {
  return compareCounts(changes, RULE);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(diffCounts({ ...RULE, held: isProductCode, count: countEffects }));
}
