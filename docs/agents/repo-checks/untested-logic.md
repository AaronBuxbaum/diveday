# untested-logic

`scripts/warn-untested-logic.mjs` is a warning, never a failure: a step in CI's `Repository safeguards` job prints one `::warning` annotation when the pull request adds or modifies a non-test `.ts` file under `src/lib`, `src/db` or `src/features` and changes no `*.test.*` file anywhere. A rename or a pure deletion does not count. It cannot tell whether a test covers the change; it asks the question on the check run, next to the e2e budget warnings. Locally: `node scripts/warn-untested-logic.mjs --base origin/main`.
