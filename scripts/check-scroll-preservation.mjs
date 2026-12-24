import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { filesUnder } from "./files-under.mjs";

/**
 * A same-page form submit must never send the reader back to the top of the
 * page: `PreserveFormScroll` (src/components/PreserveFormScroll.tsx) is
 * mounted from `src/app/layout.tsx`, the root layout, and from exactly that
 * one file, so every route gets it with nothing to add at a new layout. See
 * "A tap never sends the page back to the top" in
 * docs/design/forms-and-controls.md. A fake-link `href` (`#`, `javascript:`)
 * is Biome's `a11y/useValidAnchor`.
 *
 * @guard scroll-preservation
 * @rule surfaces
 */

const ROOT = process.cwd();
const guardedRoot = "src";
const ROOT_LAYOUT = path.normalize(path.join("src", "app", "layout.tsx"));

const listDirectory = (relative) => readdir(path.join(ROOT, relative), { withFileTypes: true });

/**
 * Whether a file's contents render `PreserveFormScroll` as JSX — `<PreserveFormScroll`
 * followed by whitespace, `/`, or `>`, so it does not also match the sibling
 * `<PreserveFormScrollEffects />` inside the component's own module, or a bare
 * `import { PreserveFormScroll } from "..."` (no `<` in front of an import).
 */
export function mountsPreserveFormScroll(contents) {
  return /<PreserveFormScroll(?=[\s/>])/.test(contents);
}

/**
 * Given every `layout.tsx` under `src/app` as `{ file, contents }`, the
 * violations of invariant 1: the root layout not mounting `PreserveFormScroll`,
 * or any other layout mounting it. Exported so
 * `check-scroll-preservation.test.mjs` can exercise both shapes — and a clean
 * tree — without a fixture tree on disk.
 */
export function findScrollMountViolations(layoutFiles) {
  const violations = [];
  const root = layoutFiles.find(({ file }) => path.normalize(file) === ROOT_LAYOUT);
  if (!root || !mountsPreserveFormScroll(root.contents)) {
    violations.push(
      `${ROOT_LAYOUT}: does not render <PreserveFormScroll /> — every route depends on this one mount for same-page scroll preservation`,
    );
  }
  for (const { file, contents } of layoutFiles) {
    if (path.normalize(file) === ROOT_LAYOUT) continue;
    if (mountsPreserveFormScroll(contents)) {
      violations.push(
        `${file}: renders <PreserveFormScroll /> — this belongs only in the root layout (${ROOT_LAYOUT}); a second mount is the per-route duplication this component replaced`,
      );
    }
  }
  return violations;
}

// Imported by the test, which must not run the scan or exit the process.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await filesUnder(
    guardedRoot,
    listDirectory,
    (relative) => path.basename(relative) === "layout.tsx",
  );

  const layoutFiles = [];
  for (const file of files) {
    layoutFiles.push({ file, contents: await readFile(path.join(ROOT, file), "utf8") });
  }

  const mountViolations = findScrollMountViolations(layoutFiles);

  if (mountViolations.length > 0) {
    console.error(
      `PreserveFormScroll mount problems:\n${mountViolations.map((v) => `- ${v}`).join("\n")}`,
    );
    console.error(
      'PreserveFormScroll belongs in exactly one place: src/app/layout.tsx. Mounting it a second time in another layout is the per-route duplication this component replaced (it used to be mounted separately in the staff shop shell, the public shop shell, and the trip-prep "ready" route, and every new bearer-token/account-lifecycle route silently had no scroll preservation until someone remembered to add it there too). Remove the extra mount, or restore the root layout\'s.',
    );
  }

  if (mountViolations.length > 0) {
    process.exit(1);
  }

  console.log(
    `scroll-preservation: PreserveFormScroll is mounted only in the root layout, across ${files.length} layouts`,
  );
}
