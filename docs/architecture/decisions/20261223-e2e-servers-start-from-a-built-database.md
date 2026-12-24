# 20261223-e2e-servers-start-from-a-built-database — E2e servers start from a database the build made

- **Status:** Accepted
- **Date:** 2026-12-23
- **Amends:** [20261024-e2e-reset-replays-a-snapshot](20261024-e2e-reset-replays-a-snapshot.md)
  (who takes the copy and when, not how a replay works)

## Context

Every e2e server paid for its own database: migrate (6 s), seed (5 s) and a first reset that
re-seeded and captured the replay plan (12 to 15 s). That is about 30 s before the first test in
each Playwright invocation, and a pull request runs seventeen (six functional shards, the offline
step, the fast lane, nine visual shards). The result is the same every time: one commit, one frozen
clock.

## Decision

- **`pnpm e2e:build` builds the database once**, beside `next build`. `scripts/e2e-db-snapshot.ts`
  opens an in-memory PGlite under the servers' own environment (`e2eServerEnv`), runs a first reset
  and one replay, and writes the data directory (`db.tar`) and the captured plan (`plan.json`) to
  `.next/e2e-db/`, so both travel in the `next-build` artifact. A snapshot that fails to build fails
  the build.
- **A server hydrates from it** (`openLocalDb`, `src/db/platform/e2e-snapshot.ts`), skipping migrate
  and seed, and its first reset adopts the saved plan, so that reset is already a replay.
- **Only the e2e fleet can load it**: `DIVEDAY_E2E=1`, no `DATABASE_URL`, `PGLITE_DATA_DIR=memory`
  and `DIVEDAY_E2E_DB_SNAPSHOT` naming the directory, a key `pnpm check:repo env` refuses in production.
- **Missing is a fallback, broken is an error.** With no `db.tar` a server migrates and seeds as
  before. A `db.tar` that does not load, or one without a readable plan, stops the server.
- **A server at another instant passes it over.** The one-day simulation moves `DIVEDAY_CLOCK`; it
  logs `e2e_db_snapshot.other_clock`, then migrates and seeds. The plan's own shop and clock check
  still guards every replay.

## Alternatives considered

- **A compressed dump**: the artifact upload compresses it already, and every server would pay to
  inflate it.
- **Adopting the plan where the database opens**: it puts `src/db` above `src/features`, and in the
  built server the reset route did not see a plan adopted there.
- **Restoring the dump on every reset**: rejected by the amended ADR; it would put back what a
  reset keeps.

## Consequences

- Measured on one local server: the first reset answers in 3.0 s as a replay, against 24.5 s
  re-seeded and captured; two specs on two workers took 32.6 s against 51.3 s. The snapshot takes
  about 27 s to build, beside the build rather than after it.
- Every worker and shard of a run holds the same row ids, where each server used to mint its own.
- Browser jobs no longer run migrate, seed and capture; the builder runs them once a build, and
  `demo-reset-snapshot.test.ts`, `e2e-snapshot.test.ts` and the seed tests hold them.
- The artifact grows by the 165 MB data directory before compression.
