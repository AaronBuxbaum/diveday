import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { judgeTags } from "./exception-tags.mjs";
import { filesUnder } from "./files-under.mjs";

/**
 * Product code under `src/app` and `src/features` calls no effect or timer except a tagged one.
 *
 * An effect or a timer in a page is how a clash between two pieces of state gets patched in
 * place of fixed, and each one left standing is copied by the next agent. Shared hooks under
 * `src/components` and `src/lib` are where one may live, named for what it does. A call to
 * `useEffect`, `useLayoutEffect`, `setTimeout`, `setInterval`, `requestAnimationFrame` or
 * `requestIdleCallback` anywhere else carries `effect-ok: <why>` on or above its line.
 *
 * @guard effects
 * @rule surfaces
 */

const ROOT = process.cwd();
const GUARD = "effect";
const ROOTS = ["src/app", "src/features"];
const CALL =
  /\b(?:useEffect|useLayoutEffect|setTimeout|setInterval|requestAnimationFrame|requestIdleCallback)\s*\(/g;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|\{\/\*)/;
const PRODUCT = /^src\/(?:app|features)\/.+\.tsx?$/;
const TEST = /\.test\.tsx?$|\.test-support\.ts$/;
const FIX =
  "Derive the value during render, do the work in the event handler that causes it, or read an outside store with useSyncExternalStore. Behavior that truly needs an effect or a timer is a named hook under src/components or src/lib that the page calls, or a call tagged `effect-ok: <why>`";

const INLINE_COMMENT = /\/\*.*?\*\/|^\s*\*\//g;

/** The 1-based line of each effect or timer call, comments left out. */
export function effectLines(source) {
  return source
    .split("\n")
    .map((text) => text.replace(INLINE_COMMENT, ""))
    .flatMap((code, index) =>
      COMMENT_LINE.test(code) ? [] : [...code.matchAll(CALL)].map(() => index + 1),
    );
}

export function isProductCode(file) {
  return PRODUCT.test(file) && !TEST.test(file);
}

export function judgeEffects(file, source) {
  const breaches = [...new Set(effectLines(source))].map((line) => ({
    line,
    message: `an effect or timer call with no tag. ${FIX}.`,
  }));
  return judgeTags({ file, source, guard: GUARD, breaches });
}

async function main() {
  const problems = [];
  let tagged = 0;
  for (const root of ROOTS) {
    const files = await filesUnder(
      root,
      (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
      (relative) => isProductCode(relative.split(path.sep).join("/")),
    );
    for (const found of files) {
      const file = found.split(path.sep).join("/");
      const source = await readFile(path.join(ROOT, file), "utf8");
      tagged += effectLines(source).length;
      problems.push(...judgeEffects(file, source));
    }
  }
  if (problems.length > 0) {
    console.error(`effects:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`effects: ok, ${tagged} tagged effect or timer calls`);
}

if (import.meta.main) await main();
