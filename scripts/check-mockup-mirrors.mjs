import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * Every screen a marketing drawing says it mirrors is still there.
 *
 * "A mockup is a claim, so it mirrors a real screen element for element"
 * (docs/product/marketing.md). A mock's docblock names what it mirrors, one `@mirrors <path>` line
 * per file, in `src/components/Marketing*.tsx` above its `export function`. A path that no longer
 * exists fails: the screen was renamed or deleted, and the drawing names something that is not
 * there. Whether the drawing still looks like the screen is a reader's call: the risk card names each
 * drawing whose screen a change edits.
 *
 * @guard mockup-mirrors
 * @rule docs
 */

const ROOT = process.cwd();
const COMPONENTS = "src/components";

/** `{ path, mock }` for every `@mirrors` line, tied to the `export function` after its docblock. */
export function readMirrors(source) {
  const found = [];
  for (const block of source.matchAll(/\/\*\*([\s\S]*?)\*\/\s*export function (\w+)/g)) {
    for (const line of block[1].matchAll(/@mirrors\s+(\S+)/g)) {
      found.push({ path: line[1], mock: block[2] });
    }
  }
  return found;
}

/** One finding per mirrored path `exists` denies, naming every drawing that mirrors it. */
export function missingScreens(entries, exists) {
  const byPath = new Map();
  for (const { path: file, mock } of entries) {
    byPath.set(file, [...(byPath.get(file) ?? []), mock]);
  }
  return [...byPath]
    .filter(([file]) => !exists(file))
    .map(
      ([file, mocks]) =>
        `${file}: does not exist, but ${mocks.join(", ")} draw it. Rename the path or retire the drawing.`,
    );
}

export function allMirrors(root = ROOT) {
  return readdirSync(path.join(root, COMPONENTS))
    .filter((name) => /^Marketing.*\.tsx$/.test(name) && !name.endsWith(".test.tsx"))
    .flatMap((name) => readMirrors(readFileSync(path.join(root, COMPONENTS, name), "utf8")));
}

/** One line per drawing whose screen is among the changed files. */
export function drawingsToCompare(entries, changed) {
  const edited = new Set(changed);
  const byMock = new Map();
  for (const { path: file, mock } of entries) {
    if (edited.has(file)) byMock.set(mock, [...(byMock.get(mock) ?? []), file]);
  }
  return [...byMock].map(
    ([mock, files]) =>
      `The marketing drawing ${mock} copies a screen that changed: ${files.join(", ")}. Compare the two if the screen looks different.`,
  );
}

function main() {
  const entries = allMirrors();
  const problems = missingScreens(entries, (file) => existsSync(path.join(ROOT, file)));
  if (problems.length > 0) {
    console.error(
      `mockup-mirrors: a drawing mirrors a screen that is gone:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    `mockup-mirrors: all ${new Set(entries.map((e) => e.path)).size} mirrored screens exist`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
