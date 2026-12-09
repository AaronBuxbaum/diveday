# What each `pnpm check:repo` guard refuses, and why

`scripts/check-repo.mjs` runs every guard concurrently and reports every failure in one
pass. **Nobody needs to read this file to run the check** — a failing guard names itself and prints
the offending line. Read the matching section below when you want the reasoning behind one: what it
protects, the incident that produced it, and the escape hatch for a line that genuinely means the
shape being refused.

Only the guards whose reasoning is not obvious from their own failure message are written up
here. The rest say everything they need to say when they go red.

This is the long-form half of one row in [AGENTS.md](../../AGENTS.md)'s command table, and it lives
here rather than there because every session loads AGENTS.md in full and almost none of them needs
this. A session that does need it is one whose check just went red, and it arrives already holding
the guard's name.

## The rules index

The repository's written rules are one layer with one index, `scripts/rules-registry.mjs`. A rule
has one of two holders: a **guard**, a `scripts/check-*.mjs` that `pnpm check:repo` spawns (the
index's `GUARDS` table is the list it spawns), or a **rule test**, a source-text test the Vitest
`guards` project collects and `pnpm test:guards` runs. Each row's sentence is the first sentence
of its holder's header comment and its sources are the ADRs, human decisions and issues that
header cites, so a rule is written once, beside the code that holds it.

`node scripts/check-repo.mjs --list` prints the index. `pnpm check:agents` refuses a holder that
is missing, opens with no header sentence, or cites a decision that does not exist, and a
`check-*.mjs` that is not in `GUARDS`. No document states how many rules there are: a stated
count goes stale the day a guard is added, and the index is the count.

Adding a rule is one act: write the holder with its header sentence, and add a guard's line to
`GUARDS` (a rule test is found by the `guards` project on its own).

## A guard earns its place

A guard that never refuses anything costs every change its runtime and every reader its rule.
Every CI run uploads a `check-repo-results` artifact (each guard, passed or failed), and those
artifacts fold into a checked-in ledger, `scripts/guard-refusals.json`: per guard, the first run
that ran it, its last refusal and its refusal count. The weekly durations-refresh workflow runs
`pnpm guards:refresh` and commits the ledger to main with the duration files; the artifacts live
90 days, the ledger keeps a refusal past that.

`pnpm guards:stale` lists the guards with no refusal in 90 days (`--days <n>` for another span).
Once a quarter, delete each one or merge it into a guard that does refuse, with its test, its
`GUARDS` line and its write-up here. Keep one only with a reason in the PR body: the ledger counts
CI refusals, so a guard agents trip locally and fix before pushing looks idle when it is not. A
guard the ledger has not seen yet is too new to judge and is listed apart.

## The guards worth reading about

One file per guard in [repo-checks/](repo-checks/); a failing guard in `pnpm check:repo` prints its own file's path when it has one.

- [Node-version](repo-checks/node-version.md)
- [CI-change-detection](repo-checks/ci-change-detection.md)
- [sentry-imports](repo-checks/sentry-imports.md)
- [assist-prompts](repo-checks/assist-prompts.md)
- [infra-ASCII](repo-checks/infra-ascii.md)
- [destructive-migration](repo-checks/migrations.md)
- [migration-graph](repo-checks/migration-graph.md)
- [Open-Graph-site](repo-checks/open-graph.md)
- [mockup-mirrors](repo-checks/mockup-mirrors.md)
- [uuid-path-segment](repo-checks/uuid-segments.md)
- [transaction-concurrency](repo-checks/db-concurrency.md)
- [notice-code](repo-checks/notice-codes.md)
- [scroll-preservation](repo-checks/scroll-preservation.md)
- [bundle-reach](repo-checks/bundle-reach.md)
- [capability-runbook](repo-checks/capability-runbook.md)
- [vocabulary](repo-checks/vocabulary.md)
- [rental-fit-caps, and the rule that was declined](repo-checks/rental-fit-caps.md)
- [locale-coverage, and the count that is now zero on purpose](repo-checks/locale.md)
- [words](repo-checks/words.md)
- [error-toasts](repo-checks/error-toasts.md)
- [numbered-lists](repo-checks/numbered-lists.md)
- [tinted-ink](repo-checks/tinted-ink.md)
- [type-ramp](repo-checks/type-ramp.md)
- [unknown-casts](repo-checks/unknown-casts.md)
- [declared-actions](repo-checks/declared-actions.md)
- [page-length](repo-checks/page-length.md)
- [comments](repo-checks/comments.md)
- [effects](repo-checks/effects.md)
- [surface-size](repo-checks/surface-size.md)
- [form-controls](repo-checks/form-controls.md)
- [voice](repo-checks/voice.md)
- [logical-property](repo-checks/logical-properties.md)
- [image-sizes](repo-checks/image-sizes.md)
- [live-trip-read](repo-checks/live-trips.md)
- [live-people-read](repo-checks/live-people.md)
- [event-scope](repo-checks/event-scope.md)
- [staff-events](repo-checks/staff-events.md)
- [roll-call-subject](repo-checks/roll-call-subject.md)
- [slug-action](repo-checks/slug-actions.md)
- [harness-env](repo-checks/harness-env.md)
- [env-reads](repo-checks/env-reads.md)
- [action-pins](repo-checks/action-pins.md)
- [trip-revision](repo-checks/trip-revision.md)
- [time-id-order](repo-checks/time-id-order.md)
- [seat-status](repo-checks/seat-status.md)
- [person-door](repo-checks/person-door.md)
- [departure-buffer](repo-checks/departure-buffer.md)
- [action-race](repo-checks/action-race.md)
- [quarantine and long literals (both in e2e-hygiene)](repo-checks/e2e-hygiene.md)
- [critical-journeys](repo-checks/critical-journeys.md)
- [stories](repo-checks/stories.md)
- [pre-hydration-click](repo-checks/pre-hydration-click.md)
- [loading-skeleton](repo-checks/loading-skeletons.md)
- [exit-curve](repo-checks/exit-curves.md)
- [design-canvas](repo-checks/design-canvases.md)
- [closing-keywords](repo-checks/closing-keywords.md)
- [follow-ups, outside `check:repo`](repo-checks/follow-ups.md)
- [tracker](repo-checks/tracker.md)
- [pr-body](repo-checks/pr-body.md)
- [referee-edits](repo-checks/referee-edits.md)
- [Now Biome rules](repo-checks/biome.md)
- [Source-text guards written as tests (the `guards` Vitest project)](repo-checks/guards-project.md)

## The path-scoped rules, in full

Each `.claude/rules/<area>.md` is a short list of rules, each naming the guard or hook that enforces it and pointing here. What those files used to carry in full (the reasoning, the incidents, and the longer route-map entries) is kept below as it stood on 2026-10-07, one section per area, so a session that needs the *why* finds it without every session paying for it.

- [The surfaces rules](repo-checks/rules-surfaces.md)
- [The db rules](repo-checks/rules-db.md)
- [The domain rules](repo-checks/rules-domain.md)
- [The e2e rules](repo-checks/rules-e2e.md)
- [The scripts rules](repo-checks/rules-scripts.md)
- [The i18n rules](repo-checks/rules-i18n.md)
- [The infra rules](repo-checks/rules-infra.md)
- [coverage-floors](repo-checks/coverage-floors.md)
- [untested-logic](repo-checks/untested-logic.md)
- [adrs and dependencies](repo-checks/adrs.md)
