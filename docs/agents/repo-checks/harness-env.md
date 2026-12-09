# harness-env

The harness-env one (`scripts/check-harness-env.mjs`, also `pnpm check:harness-env`) fails a read of `DIVEDAY_E2E` or `DIVEDAY_CLOCK` in `src/` outside `src/lib/platform/runtime-mode.ts` and its shrinking `REMAINING` list (issue #2781). The harness predicate had been spelled in a dozen files over `DATABASE_URL`, `NODE_ENV` and `DIVEDAY_E2E`, and the spellings drifted: the tile swap had no `DATABASE_URL` guard at all. Product code now asks `runtimeMode()`, which fails closed whenever `DATABASE_URL` is set. A listed file that no longer reads a variable fails too.
