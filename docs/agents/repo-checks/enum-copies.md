# enum-copies

`scripts/check-enum-copies.mjs` refuses a database enum whose values are typed more than once under `src` (tests and seed data aside). A typed copy catches a wrong value and nothing catches a missing one, so a value added to the enum leaves each copy one short until a form refuses it.

Keep the list in `src/lib`, build the `pgEnum` from it and import it everywhere else, so a client file never imports the schema. A reader that needs its own order writes `everyMember<T>()([...])` (`src/lib/platform/every-member.ts`), which the compiler refuses when it is short. Lists of fewer than three values, subsets and type unions are not read. Tests: `scripts/check-enum-copies.test.mjs`.
