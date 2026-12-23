# type-casts

`scripts/check-type-casts.mjs` counts every `value as Type` and `<Type>value` in each TypeScript file (product code, tests, `e2e/`, `infra/`, `scripts/`, `benchmarks/`) and refuses a file above its number in the `type-casts` section of `scripts/ratchets.json`, or a file with none banked that gains one. `as const` and `satisfies` are not casts. A fall is not refused: bank it with `node scripts/check-type-casts.mjs --write`, so the list shrinks until it is empty.

A cast switches the compiler off for one value: a renamed column or a changed payload still compiles, and a test keeps passing against a shape the product never makes.

In product code the fix is to type the value at its source: `$type<>()` on a jsonb column, a zod parse for data from outside, a type guard that really checks.

In a test:

- An element, an error, a `FormData` or an SDK command: `instance(value, HTMLInputElement)` from `src/test/narrow.ts`, which fails the test when the value is something else. `getByLabelText<HTMLInputElement>()` checks nothing, so it is a cast by another name.
- Text or a plain object from a mock's recorded call: `text(value)` or `record(value)`, or type the mock (`vi.fn<typeof send>()`) so its calls are typed already.
- A row: the complete builder in `src/test` (`aTrip`, `aWaiverRecord`, `aReadinessRow`), with only the fields the test is about.
- Input that is wrong on purpose: `// @ts-expect-error <why>` on the line above. The compiler reports it once the input stops being wrong, which a cast never does.

A helper that takes `unknown` and returns a type it did not check is the same cast with a name; do not write one.
