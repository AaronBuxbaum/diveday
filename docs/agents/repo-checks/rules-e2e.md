# The e2e rules

For `e2e/`; the rules themselves are in `.claude/rules/e2e.md`.

- **Focused runs only, locally.** `pnpm e2e <spec> --reporter=line`, or `pnpm e2e:run <spec>` after
  one `pnpm e2e:build`. The whole suite belongs to CI, and `scripts/guard-bash.mjs` refuses the
  bare form ([docs/agents/verifying.md](../verifying.md)).
- **Every worker owns a server and a database**, and `/api/test/reset` restores the shared
  `blue-mantis` fixture's **schedule** before each test — but not the shop's **configuration**
  (the `RESET_KEEPS` list in `src/db/people/delete-path-coverage.test.ts`). **A test that writes shop-wide
  settings takes a shop of its own**: the lazy `privateShop` fixture in `e2e/fixtures.ts` (ADR
  20260815-per-test-private-shops). Never a `finally` that puts the setting back — nothing enforces
  it and it does not survive the failure it is there for. Each invocation derives a per-worktree
  base port; `E2E_BASE_PORT` overrides it.
- **No timing guesses.** `waitForTimeout`, `networkidle`, spec-level `retries:` and hand-rolled retry
  loops are refused by `pnpm check:repo e2e-hygiene`, with no way past on a line. A press meant to beat
  hydration holds the script back (`holdClientChunk`); a thing that must not change for a while goes
  through `staysTheSame`, which keeps looking until the time is up. The suite runs `retries: 0` so a flake fails loudly and gets root-caused; the fix for a race is always
  waiting for what the destination page itself renders.
- **An absence assertion pairs with a positive query.** A locator naming a string nothing renders
  any more satisfies `.toHaveCount(0)` for the wrong reason, so keep the same string queried
  positively somewhere in the spec — that pairing is the only thing that proves the name still
  matches anything. It is a convention, not a guard: the rule was written and swept, and it flags
  98 lines across 46 of the 112 files here, so it is not live (#1403, counts in
  [docs/agents/repo-checks.md](../repo-checks.md)).
- **A failing or flaky test is part of the work, even when unrelated to your change.** Fix it, or,
  for a proven flake, quarantine it with an open issue and an expiry at most 7 days out
  (`@quarantine`, [above](e2e-hygiene.md#quarantine-and-retyped-copy-both-in-e2e-hygiene)); never skip it,
  widen a timeout, or leave it red. Search open PRs first for a fix already in flight on the same
  spec.
- **Find by role and message key, not a sentence.** A locator literal that one en-US bundle
  key holds is refused by `check:e2e-hygiene`'s `copy-literal` rule.
- **Screenshots are full-size and unfiltered; bound the *page*, not the capture.** A surface that
  screenshots enormous is telling you the page is unbounded, and the fix is pagination (or a default
  range) in the product — never a `?filter=` in the spec that shrinks the picture. Narrowing a
  capture to make it cheap silently narrows what it can catch; the orders index was found this way:
  323 seeded orders, no pager, no baseline at all.
- **A panel that only renders when something has gone wrong** is photographed through
  a fact on `/api/test/shop`, never by seeding the failure into the demo shop. Add it as a fact in
  `src/test/shop-facts/index.ts` (the route applies `?facts=name,…`) and a capture beside the surface's calm one.
- **Route coverage**: every `src/app/**/page.tsx` route has a spec and an `e2e/visual-*.spec.ts`
  capture, or a written `exempt` reason. Coverage is derived from the path literals in `e2e/`
  (a spec that names the route's URL covers it; a capture after that URL inside one `test(`
  photographs it), and `scripts/route-coverage.json`
  holds only the exceptions — specs and captures that reach a route by clicks, and exemptions.
  `--write` prunes the file back to them, `--absorb` records a merge-in loss, `--report` prints the
  table. `loadCoverage` is the computed ledger `pnpm agent:health` reads for the visual share.
- **Fixtures**: prefer `staffContext.newPage()` and the exported fixtures; `pnpm check:repo e2e-fixtures`
  flags a hand-built context.
- **The clock is frozen at the harness boundary** (`TEST_FROZEN_CLOCK`); never stabilise a capture
  by masking moving text.
- **Visual diffs**: baselines live in S3 keyed by git commit (ADR
  20260729-reg-suit-visual-regression) — nothing to regenerate locally. "Approving" an intentional
  change means saying in the PR *why* the pixels moved and merging. Baselines are rendered on CI's
  Linux runners; on macOS nearly everything reads as changed — triage from the CI report.
- **The critical journeys keep their test** (`pnpm check:repo critical-journeys`); every other flow
  and surface takes what testing.md's six-step list gives it.
