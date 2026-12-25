# coverage-floors

`scripts/coverage-floors.mjs` reads the whole unit run's branch coverage, outside `check:repo` (it needs a coverage run; CI's `coverage-floors` job, or `pnpm coverage:floors`). It keeps no stored number and refuses one thing: **a safety file with a branch no test takes**, whether or not the change touched it.

There is no tag to excuse one: add a test that takes the branch, delete a branch nothing can reach, or type the value so the branch cannot exist.

Which files are safety files is derived: `scripts/coverage-safety-files.mjs` takes every non-test `.ts` or `.tsx` under `src/lib`, `src/db` and `src/features` that the `dive-domain-expert` patterns in `scripts/check-pr-body.mjs` (`REVIEWS`) match, drops `src/db/seed/`, `*-copy`, test-support and `.d.ts` files, and adds the hand-kept money and authorization files.
