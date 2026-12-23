# import-cycles

`scripts/check-import-cycles.mjs` builds the static runtime import graph of every non-test `.ts` and `.tsx` module under `src`, resolving `@/` and relative specifiers as the compiler does, and refuses two shapes:

- A cycle anywhere. Inside one, which module finishes evaluating first depends on which file a route imported first, a constant read at load time can still be undefined, and every member depends on all the others: one of them once held 55 `src/db` modules. There is no list of exemptions.
- Any module in `BOOTSTRAP_MODULES` (the dev bootstrap, the demo keeper, the seed, the Stripe account reads, the trips barrel) in what loading `src/db/client.ts` evaluates. Every route that touches the database imports `client.ts`, which opens, migrates and seeds it, and a production `getDb()` must not evaluate them.

An edge is a static runtime import: `import`, `export … from`, a bare `import "…"`. A type-only import is erased by the compiler, and a dynamic `import()` runs after the importing module has finished evaluating, so neither decides evaluation order. That is why `client.ts` loads the bootstrap with `import()`.

A group of modules that all reach one another is one refusal, printed as its shortest cycle, `file:line -> file:line -> …`, so the import to cut is named; when the group is larger than that cycle its size is given, and cutting one cycle can show the next.

The fix for a cycle is structure, never a dynamic `import()`, which only hides it:

- **Import the file, not the barrel.** A db module that wants one predicate takes `trips-queries.ts`, not the `trips.ts` barrel that re-exports the whole aggregate.
- **Move what both sides share into a leaf**, as `src/db/demo/rehearsal-holds.ts` holds what the send path asks of a rehearsal, apart from the sweep that cancels its seats, and `src/db/schema/course-elearning-codes.ts` holds the one course table that points at a booking.
- **Move the function to the module that owns it**, or have the caller pass what the callee reached back for.

A `BOOTSTRAP_MODULES` entry whose file no longer exists is refused too, so a move updates the list.
