# source-reading-tests

`scripts/check-source-reading-tests.mjs` finds the tests under `src` (`*.test.*` and `*.spec.*`, any of `.ts .tsx .mts .cts .js .jsx .mjs .cjs`) that read a product source file as text, and refuses each unless it says `// source-read-ok: <why>`. The tag covers the file; one with no reason, or in a test that reads no source, is refused.

Such a test asserts on substrings of the code: it passes when the screen is broken and fails on a harmless refactor. Render the component or call the function and assert on what a person sees or what comes back (`src/app/shop/[shopSlug]/gear/rentals/_components/RentOutPanel.composition.test.ts`). A rule about the shape of code is a GritQL rule under `scripts/lint-rules/` or a `check:repo` guard.

What counts as one read, after comments are dropped:

- a `readFile(`/`readFileSync(`/`createReadStream(` call, under its own name or the name a `node:fs` import gives it (`readFileSync as load`), whose argument names a code file (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.css`);
- such a call whose argument names no file at all (a variable, a URL built earlier), in a test that names a code file somewhere outside its imports: the walk over `/\.tsx?$/` and the `new URL("./actions.ts", …)` read later;
- a `?raw` import of a code file, and an `import.meta.glob(…)` over code files that asks for `raw`;
- an import of a source reader under `src/test/`, by `@/test/…` or by relative path: at least one read, plus each call to `sourceFiles`, `readGlobalsCss` or `routeSource`. A reader is `src/test/source`, `stylesheet`, `route-source`, any other non-test file under `src/test/` whose own code reads source by the rules above or imports `scripts/source-tree.mjs`, and any file that imports a reader.

Reads of JSON message bundles, markdown, images, binary fixtures and config files (`crons.json`, `ci.yml`) are not counted. Tests: `scripts/check-source-reading-tests.test.mjs`.
