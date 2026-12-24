# coverage-floors

`scripts/coverage-floors.mjs` reads the whole unit run's branch coverage, outside `check:repo` (it needs a coverage run; CI's `coverage-floors` job, or `pnpm coverage:floors`). It keeps no stored number and refuses two things:

- **A changed line that leaves a branch no test takes.** Both the line a branch opens on and the line a side starts on count. There is no tag to excuse one: add a test that takes the branch, delete a branch nothing can reach, or type the value so the branch cannot exist.
- **A safety file with fewer than 80% of its branches tested**, changed or not, so deleting tests cannot hollow out a file nobody edited.

On a push to `main` only the second applies: there is no change to read.

Which files are safety files is derived: `scripts/coverage-safety-files.mjs` takes every non-test `.ts` or `.tsx` under `src/lib`, `src/db` and `src/features` that the `dive-domain-expert` patterns in `scripts/check-pr-body.mjs` (`REVIEWS`) match, drops `src/db/seed/`, `*-copy`, test-support and `.d.ts` files, and adds the hand-kept money and authorization files.
