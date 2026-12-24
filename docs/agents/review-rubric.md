# Review rubric

The report shape for `dive-domain-expert`, `security-reviewer` and `referee-reviewer`. The report is
the review's receipt: the `SubagentStop` hook (`scripts/save-review-receipt.mjs`) saves it as
`.agent-out/reviews/<sha>/<agent>.md`, `<sha>` being the commit the prompt (else the report) names,
else HEAD, and sends the reviewer back once when it misses this shape. A session runs the hooks of
the checkout it started in, so where `pnpm agent:doctor`'s "hooks checkout" row names this hook as
not running, save the report to a file and run
`node scripts/review-receipt.mjs save --agent <name> --head <sha> --report <file>`, which applies
the same check. Receipts are read from every worktree of the clone.

`scripts/check-pr-body.mjs` accepts a "launched" line only with a receipt for a commit of this
branch (in its history, not already on `origin/main`): a `PASS`; an `ISSUES` whose every confirmed
or loosened finding names a `*.review.test.*` (held to failing before the fix below); or an
`ISSUES` followed by a `PASS` for a later commit. A `BLOCKED` receipt never counts. A posted
receipt counts only when the repository's owner published it, or a cloud session did, which GitHub
names `claude[bot]`.

```text
Verdict: ISSUES
## Findings
- confirmed: a diver with a lapsed card boards; proof: `pnpm test src/lib/boarding/readiness/lapsed.review.test.ts`
- possible: an offline mark replays after a later one; proof: `src/lib/boarding/arrival.ts:88`
## Dropped
- a cross-shop read in the export; a guard already holds it
```

- **Verdict** is the first line: `PASS` (nothing to fix), `ISSUES` (at least one finding) or
  `BLOCKED` (the review could not be done, with a `Blocked: <reason>` line).
- **Each finding** is one bullet under `## Findings`, labelled, with its proof in backticks: the
  command you ran and saw fail, or the `path:line` you traced. A bullet with no backticked proof is
  refused.
  - `dive-domain-expert`, `security-reviewer`: **confirmed** (a test you wrote as a new
    `*.review.test.ts` beside the code fails for the reason you state, or, for a fault no unit test
    reaches, an input traced to the wrong result) or **possible** (neither). `PASS` carries no
    confirmed finding. Each finding cites the line it violates (glossary entry, ADR, rule) and says
    why it is wrong for a real diver or shop.
  - `referee-reviewer`: one bullet per rule change, **loosened**, **neutral** or **tightened**,
    with the test or check that still catches the old case, run, as proof. `PASS` is "ok to merge" and
    carries no loosened change.
- **Dropped** closes the report: each finding considered and not proved, with why (no failing
  test, a guard already holds it, out of scope), or `none`.

The implementer renames each confirmed finding's `*.review.test.ts` into the regression test
(`foo.review.test.ts` becomes `foo.test.ts` or `foo.<case>.test.ts`, beside it).
`node scripts/review-proof.mjs` runs that test at the reviewed commit (it must fail) and at HEAD
(it must pass); the `Reviews` status runs it on every pull request with a posted receipt. When the fix was in the
test itself, the test passes at both commits: only the same reviewer's later `PASS` receipt on
this branch clears that finding.

Post the receipts with `node scripts/review-receipt.mjs post --pr <number>` once the pull request
exists. Each goes to the pull request's **Artifacts tab** (a GitHub preview, switched on per account
under Feature preview) as `<agent> <commit>`, and `.github/workflows/reviews.yml` sets the
**`Reviews` status** again. The status is its own check, not part of the CI run, so a late report
never needs CI run again:

- **yellow**: a review is still owed; post it when it is done.
- **red**: a review found something no later `PASS` clears, or the description needs a fix. An edit
  to the description is judged again by itself.
- **green**: nothing is owed. A lower layer of a stack is green as covered by the top.

With no new receipt, `post` only has the status judged again.
