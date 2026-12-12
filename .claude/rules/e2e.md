---
paths:
  - "e2e/**"
  - "playwright.config.ts"
  - "scripts/route-coverage.json"
---

# Rules for `e2e/`

The **e2e-and-visual** and **visual-triage** skills are the procedures; the **debug** skill covers a
red run. The table at the end lists what a machine holds; the reasoning and the incidents are in
[docs/agents/repo-checks/rules-e2e.md](../../docs/agents/repo-checks/rules-e2e.md).

- **Focused runs only, locally**: `pnpm e2e <spec> --reporter=line`, or `pnpm e2e:run <spec>` after
  `pnpm e2e:build`; `scripts/guard-bash.mjs` refuses the bare form.
- **A test that writes shop-wide settings takes `privateShop`** (`e2e/fixtures.ts`), never a
  `finally` that puts the setting back; a fact that writes a table the reset keeps is `privateOnly`, and
  `/api/test/shop` refuses it on the shared shop (`src/test/shop-facts/index.shared-shop.test.ts`); `/api/test/reset` restores the schedule, not the
  configuration (`RESET_KEEPS` in `src/db/people/delete-path-coverage.test.ts`; ADR
  20260815-per-test-private-shops).
- **No timing guesses**: `waitForTimeout`, `networkidle`, spec-level `retries:` and retry loops fail
  `pnpm check:e2e-hygiene` unless the line says `diveday:allow-e2e-hygiene <rule>: <why>`. The suite
  runs `retries: 0`; CI allows one `--last-failed` rerun only when the structured per-test proof in
  `scripts/e2e-retry-policy.mjs` classifies every failure as a wedge; mixed or unknown failures stay
  red (#2633). On main only, a visual shard reruns any failed capture once and files one that passed
  only on the rerun as a `needs-triage` issue (H-20261022-visual-rerun-on-main).
- **Never navigate straight off a submit**: wait on the action's `?notice=` redirect or on what the
  row shows; reading the field back is not a wait (`check:e2e-hygiene`, `action-race`).
- **A click lands after React owns the page**: every `goto`/`reload`/`waitForURL` on a fixture page
  waits for the staff Search trigger's and section navs' `data-hydrated` (`settleStaffHydration`, `e2e/fixtures.ts`);
  a click after a `waitUntil: "commit"` opt-out fails `check:e2e-hygiene`, `pre-hydration-click`.
- **An absence assertion pairs with a positive query** of the same string elsewhere in the spec.
  A convention, not a guard (#1403).
- **A failing or flaky test is part of the work**, even when unrelated; search open PRs for a fix
  in flight first. A proven flake is fixed or quarantined, never skipped: tag it `@quarantine` with
  `// diveday:quarantine #<open issue> until <YYYY-MM-DD>: <what flakes>` on its line or the four
  above, at most 7 days out, at most 3 at once (`check:e2e-hygiene`). It then runs only in
  `e2e-nightly.yml` (`DIVEDAY_RUN_QUARANTINE=1`); the day after expiry every branch goes red.
- **Find by role and message key, never a sentence**: a new `getByText`/`toContainText` literal of
  40+ characters fails `check:e2e-hygiene` (a ratchet; the old ones are banked and only fall).
  ```ts
  import { diverTranslator } from "../src/i18n/messages";
  import { staffTranslator } from "../src/i18n/staff-messages";
  const diver = diverTranslator("en-US");
  const staff = staffTranslator("en-US");
  await page.getByRole("button", { name: "Leave my review" }).click();
  await expect(page.getByText(diver("reviews.savedPending"))).toBeVisible();
  await expect(page.getByText(staff("reviews.notice.publishedManyOther", { count }))).toBeVisible();
  ```
  Seed data is not copy: import its constant or quote fewer words.
- **A test's budget is one call with its measured reason**: `test.slow()` or `test.setTimeout()`,
  never both (Biome rule `testBudget`). Each CI shard's summary lists the tests over half
  their own budget, and annotates those over 80% on their line (`scripts/e2e-budget-report.mjs`,
  #1906).
- **An HTTP contract takes the `request` fixture**, not a page: a redirect read with
  `maxRedirects: 0`, a feed, a probe (`e2e/seo.spec.ts`).
- **A geometry fix is proven by a capture**, not a class assertion; a rule read from source is a
  `check:repo` guard or a `guards` test, never a unit test beside the component
  ([testing.md](../../docs/engineering/testing.md#what-each-layer-is-for)).
- **Bound the page, not the capture**: a huge screenshot means the page needs a pager, never a
  `?filter=` in the spec.
- **A trouble state is photographed through a named fact** (`src/test/shop-facts/index.ts`, applied by `POST /api/test/shop`),
  never seeded into the demo shop.
- **Every route has a spec and a capture**, derived from the path literals in `e2e/`, or a hand
  entry in `scripts/route-coverage.json` (click-reached coverage, or a written `exempt` reason):
  `pnpm check:route-coverage`.
- **Fixtures**: `staffContext.newPage()` and the exported fixtures (`pnpm check:e2e-fixtures`).
- **The clock is frozen at the harness** (`TEST_FROZEN_CLOCK`); never mask moving text (`screenshotMask` lint rule).
- **Visual baselines live in S3 by commit**, rendered on CI's Linux runners (ADR
  20260729-reg-suit-visual-regression); approving a change is saying in the PR why the pixels moved.
  A capture whose test you rename or delete reads as deleted, not as a lost capture; one whose test
  still runs but no longer shoots it fails the compare (the ADR's 2026-11-06 amendment).
- **A test that proves a user story says so**: `// story: ID` on the line above it
  ([stories](../../docs/product/stories/README.md), `pnpm check:stories`); a changed behavior edits
  its story in the same PR.
- **The critical journeys keep their test**: the table in
  [testing.md](../../docs/engineering/testing.md#critical-journeys), held by
  `pnpm check:critical-journeys`; renaming a journey's test renames its row. Everything else takes
  what testing.md's six-step list gives it.

<!-- Held by a machine: generated by scripts/rule-tables.mjs from RULE_FILES; pnpm regen rewrites it -->
## Held by a machine

| Holder | Holds |
| --- | --- |
| pnpm check:critical-journeys | **The critical journeys keep their browser test.** |
| pnpm check:e2e-fixtures | The e2e harness holds three invariants: a page a spec opens itself is Activity-safe, a test route that reaches a shop is demo-gated, and every test route a caller names exists. |
| pnpm check:e2e-hygiene | E2E specs may not paper over a race — they must wait for the thing the page itself renders when the awaited work is done. |
| pnpm check:route-coverage | Every route a person reaches is driven by an `e2e/` spec and photographed by a capture in an `e2e/visual-*.spec.ts`, or says in writing why not. |
| pnpm check:stories | **Every user story names its proof, and every proof names a real story.** |
| Biome rule `screenshotMask` | a masked capture cannot catch what moved under the mask. |
| Biome rule `testBudget` | a test's budget is one call with its measured reason, test.slow() or test.setTimeout(ms), never both: the later call replaces the first, so one of the two stated reasons is false (.claude/rules/e2e.md). |
| Biome rule `testRoute` | a test route handler is export const VERB = defineTestRoute(async (request) => …) (src/features/platform/e2e-test-routes/rules.ts), which refuses without the harness bearer before the handler runs. |
<!-- end of generated table -->
