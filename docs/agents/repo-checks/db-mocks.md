# db-mocks

`scripts/check-db-mocks.mjs` counts `vi.mock` / `vi.doMock` of a `src/db` module, named by `@/db` or by a relative path, in the tests under `src/db` and lets the number only fall. A db test exists to run its query against a real database (`fileScopedShopContext` in `src/test/db.ts`); a mock of `@/db` replaces the query with what the author expected it to return. Mock the framework edge instead: `next/*`, the session, provider HTTP through `src/test/fakes.ts`.

It is a count rather than a lint rule because the existing mocks live in tests that need rewriting against the database first; once the count reaches zero, a GritQL rule over `src/db/**/*.test.ts` replaces it. Mocks of `@/db` outside `src/db` (action and page tests in `src/app`) are not counted.
