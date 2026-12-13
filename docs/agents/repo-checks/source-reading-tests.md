# source-reading-tests

`scripts/check-source-reading-tests.mjs` finds the tests under `src` (`*.test.ts`, `*.test.tsx`) that read a product source file as text, and holds them to a named list in `scripts/ratchets.json` (section `source-reading-tests`, each file with its number of reads). A test that is not on the list and reads source is refused; a listed test that reads more is refused; a test that leaves the list or reads less must be banked with `node scripts/check-source-reading-tests.mjs --write`, so the list only shrinks.

Such a test asserts on substrings of the code: it passes when the screen is broken and fails on a harmless refactor. Render the component or call the function and assert on what a person sees or what comes back (`src/app/shop/[shopSlug]/gear/rentals/_components/RentOutPanel.composition.test.ts`). A rule about the shape of code is a GritQL rule under `scripts/lint-rules/` or a `check:repo` guard.

What counts as one read, after comments are dropped:

- a `readFile(`/`readFileSync(` call whose argument names a code file (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.css`);
- a `readFile(`/`readFileSync(` call whose argument names no file at all (a variable, a URL built earlier), in a test that names a code file somewhere: the walk over `/\.tsx?$/` and the `new URL("./actions.ts", …)` read later;
- a `?raw` import of a code file;
- a call to the source readers in `src/test/` (`sourceFiles`, `readGlobalsCss`, `routeSource`), at least one for a test that imports them.

Reads of JSON message bundles, markdown, images, binary fixtures and config files (`crons.json`, `ci.yml`) are not counted. Tests: `scripts/check-source-reading-tests.test.mjs`.
