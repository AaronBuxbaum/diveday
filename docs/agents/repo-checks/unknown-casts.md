# unknown-casts

The unknown-casts guard (`scripts/check-unknown-casts.mjs`) counts `as unknown as` in production
source under `src`, per file, and lets a count only fall. Tests, `*.test-support.*`,
`*-test-fixtures.*` and `src/test/` are left out: a fixture builds a partial row on purpose.

A cast through `unknown` stops the compiler checking, so a renamed column, a changed jsonb payload
or a raw SQL result of a new shape compiles and fails at runtime. The fix is to type the value
where it enters: `$type<>()` on a jsonb column, zod for a payload from outside, `DbExecutor` for a
reader a transaction calls. When it goes red on a new cast, do that instead of raising the number;
`--write` banks a fall, and `--absorb "<why>"` records a rise with its reason.
