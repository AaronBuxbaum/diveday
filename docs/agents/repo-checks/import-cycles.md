# import-cycles

`scripts/check-import-cycles.mjs` builds the static runtime import graph of every non-test `.ts` and `.tsx` module under `src`, resolving `@/` and relative specifiers as the compiler does, and refuses two shapes:

- `src/db/client.ts` on an import cycle. It is the module every route that touches the database imports, and it opens, migrates and seeds that database. A cycle through it makes evaluation order depend on which file a route imported first, and makes every db module a dependency of every other one. The graph spans all of `src`, not only `src/db`: a way back once ran through `src/lib/money/payments/`.
- Any module in `BOOTSTRAP_MODULES` (the dev bootstrap, the demo keeper, the seed, the Stripe account reads, the trips barrel) in what loading `client.ts` evaluates. A production `getDb()` must not evaluate them.

An edge is a static runtime import: `import`, `export … from`, a bare `import "…"`. A type-only import is erased by the compiler, and a dynamic `import()` runs after the importing module has finished evaluating, so neither decides evaluation order. That is why `client.ts` loads the bootstrap with `import()`.

Each refusal prints the chain as `file:line -> file:line -> …`, so the import to cut is named. The fix is to move what the cycle shares into a leaf module (as `src/db/platform/query-helpers.ts` holds the query helpers) or to load the far side dynamically. A `BOOTSTRAP_MODULES` entry whose file no longer exists is refused too, so a move updates the list.
