# enum-copies

`scripts/check-enum-copies.mjs` refuses a database enum whose values are typed more than once under `src` (tests and seed data aside), as an array or as a string-literal type union (`null` beside the words does not excuse it). A typed copy catches a wrong value and nothing catches a missing one, so a value added to the enum leaves each copy one short until a form refuses it.

Keep the list in `src/lib`, build the `pgEnum` from it and import it everywhere else, so a client file never imports the schema. A reader that needs its own order writes `everyMember<T>()([...])` (`src/lib/platform/every-member.ts`), which the compiler refuses when it is short. A type is `(typeof LIST)[number]`, or for a list the schema types itself, the named type beside the `pgEnum`, taken with `import type`. Lists and unions of fewer than three values, subsets and supersets are not read. Tests: `scripts/check-enum-copies.test.mjs`.
