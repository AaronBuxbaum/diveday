# type-casts

`scripts/check-type-casts.mjs` refuses every `value as Type` and `<Type>value` in a TypeScript file (product code, tests, `e2e/`, `infra/`, `scripts/`, `benchmarks/`), a cast through `unknown` included. `as const` and `satisfies` are not casts. It keeps no number: there is no section for it in `scripts/ratchets.json` and nothing to bank, so two branches cannot conflict over it.

A cast switches the compiler off for one value: a renamed column or a changed payload still compiles, and a test keeps passing against a shape the product never makes.

In product code the fix is to type the value at its source: `$type<>()` on a jsonb column, a zod parse for data from outside, a type guard that really checks (`isOneOf` in `src/lib/platform/is-one-of.ts`, `keysOf` in `src/lib/platform/typed-record.ts`, `allOf` in `src/db/platform/conditions.ts`).

In a test:

- An element, an error, a `FormData` or an SDK command: `instance(value, HTMLInputElement)` from `src/test/narrow.ts`, which fails the test when the value is something else. `getByLabelText<HTMLInputElement>()` checks nothing, so it is a cast by another name.
- A drawn server element: `elementOf(node, Component)` or `onlyDrawn(tree, Component)` from `src/test/element-of.ts`, which type its props from the component.
- Text or a plain object from a mock's recorded call: `text(value)` or `record(value)`, or type the mock (`vi.fn<typeof send>()`) so its calls are typed already.
- A row: the complete builder in `src/test` (`aTrip`, `aWaiverRecord`, `aReadinessRow`), with only the fields the test is about. A database nothing may query: `EMPTY_DB` in `src/test/sentinel-db.ts`.
- Input that is wrong on purpose: `// @ts-expect-error <why>` on the line above. The compiler reports it once the input stops being wrong, which a cast never does.

A helper that takes `unknown` and returns a type it did not check is the same cast with a name; do not write one.

## No exception

No comment excuses a cast. A value the types cannot express takes a type guard that checks it, or a change to the type at its source. It replaced the Biome rule `unknownCast`, which held only a cast through `unknown` in product code.
