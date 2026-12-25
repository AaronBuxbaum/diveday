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
has one of two holders: a **guard**, a `scripts/check-*.mjs` whose header says `@guard <id>` and
which `pnpm check:repo` spawns (`pnpm check:repo <id>` runs it alone, with any flags after it), or a
**rule test**, a source-text test the Vitest `guards` project collects and `pnpm test:guards` runs.
Each row's sentence is the first sentence of its holder's header comment and its sources are the
ADRs, human decisions and issues that header cites, so a rule is written once, beside the code that
holds it.

`node scripts/check-repo.mjs --list` prints the index, and `node scripts/rule-tables.mjs [rule-file]`
prints the guards and lint rules each `.claude/rules/` file's `@rule` lines gather. `pnpm check:repo
agents` refuses a holder that is missing, opens with no header sentence, names no rule file, or
cites a decision that does not exist, and a `check-*.mjs` that neither spawns nor runs on a
schedule. No document states how many rules there are: a stated count goes stale the day a guard is
added, and the index is the count.

Adding a rule is one act: write the holder with its header sentence and its tags.

## A guard earns its place

A guard that never refuses anything costs every change its runtime and every reader its rule.
Every CI run uploads a `check-repo-results` artifact (each guard, passed or failed), and those
artifacts fold into a checked-in ledger, `scripts/guard-refusals.json`: per guard, the first run
that ran it, its last refusal and its refusal count. The weekly durations-refresh workflow runs
`pnpm guards:refresh` and commits the ledger to main with the duration files; the artifacts live
90 days, the ledger keeps a refusal past that.

`pnpm guards:stale` lists the guards with no refusal in 90 days (`--days <n>` for another span).
Once a quarter, delete each one or merge it into a guard that does refuse, with its test and
its write-up here. Keep one only with a reason in the PR body: the ledger counts
CI refusals, so a guard agents trip locally and fix before pushing looks idle when it is not. A
guard the ledger has not seen yet is too new to judge and is listed apart.

## The guards worth reading about

One file per guard in [repo-checks/](repo-checks/); a failing guard in `pnpm check:repo` prints its own file's path when it has one.

- [Node-version](repo-checks/node-version.md)
- [CI-change-detection](repo-checks/ci-change-detection.md)
- [assist-prompts](repo-checks/assist-prompts.md)
- [destructive-migration](repo-checks/migrations.md)
- [migration-graph](repo-checks/migration-graph.md)
- [mockup-mirrors](repo-checks/mockup-mirrors.md)
- [uuid-path-segment](repo-checks/uuid-segments.md)
- [transaction-concurrency](repo-checks/db-concurrency.md)
- [floating-promises](repo-checks/floating-promises.md)
- [db-mocks](repo-checks/db-mocks.md)
- [import-cycles](repo-checks/import-cycles.md)
- [offline-manifest-bundle](repo-checks/offline-manifest-bundle.md)
- [label-maps](repo-checks/label-maps.md)
- [raw-messages](repo-checks/raw-messages.md)
- [search-expressions](repo-checks/search-expressions.md)
- [stylesheet](repo-checks/stylesheet.md)
- [focus-rings](repo-checks/focus-rings.md)
- [palette](repo-checks/palette.md)
- [font-faces](repo-checks/font-faces.md)
- [source-reading-tests](repo-checks/source-reading-tests.md)
- [notice-code](repo-checks/notice-codes.md)
- [scroll-preservation](repo-checks/scroll-preservation.md)
- [bundle-reach](repo-checks/bundle-reach.md)
- [vocabulary](repo-checks/vocabulary.md)
- [locale-coverage, and the count that is now zero on purpose](repo-checks/locale.md)
- [words](repo-checks/words.md)
- [styles: tokens, type-ramp, tinted-ink, logical-properties, exit-curves](repo-checks/styles.md)
- [page-length](repo-checks/page-length.md)
- [comments](repo-checks/comments.md)
- [effects](repo-checks/effects.md)
- [component-state](repo-checks/component-state.md)
- [copy-types](repo-checks/copy-types.md)
- [route-doors](repo-checks/route-doors.md)
- [client-values](repo-checks/client-values.md)
- [id-params](repo-checks/id-params.md)
- [type-casts](repo-checks/type-casts.md)
- [form-controls](repo-checks/form-controls.md)
- [voice](repo-checks/voice.md)
- [image-sizes](repo-checks/image-sizes.md)
- [action-pins](repo-checks/action-pins.md)
- [action-race](repo-checks/action-race.md)
- [quarantine and long literals (both in e2e-hygiene)](repo-checks/e2e-hygiene.md)
- [critical-journeys](repo-checks/critical-journeys.md)
- [stories](repo-checks/stories.md)
- [pre-hydration-click](repo-checks/pre-hydration-click.md)
- [loading-skeleton](repo-checks/loading-skeletons.md)
- [design-canvas](repo-checks/design-canvases.md)
- [closing-keywords](repo-checks/closing-keywords.md)
- [follow-ups, outside `check:repo`](repo-checks/follow-ups.md)
- [tracker](repo-checks/tracker.md)
- [pr-body](repo-checks/pr-body.md)
- [referee-edits](repo-checks/referee-edits.md)
- [Now Biome rules](repo-checks/biome.md)
- [Source-text guards written as tests (the `guards` Vitest project)](repo-checks/guards-project.md)

## The path-scoped rules, in full

Each `.claude/rules/<area>.md` is a short list of rules, each naming the guard or hook that enforces it and pointing here. What those files used to carry in full (the reasoning, the incidents, and the longer route-map entries) is kept below, one page per area, so a session that needs the *why* finds it without every session paying for it; a section whose guard or lint rule already says the reason and the fix in its refusal is deleted, because the refusal reaches the session that needs it.

- [The surfaces rules](repo-checks/rules-surfaces.md)
- [The db rules](repo-checks/rules-db.md)
- [The domain rules](repo-checks/rules-domain.md)
- [The e2e rules](repo-checks/rules-e2e.md)
- [The scripts rules](repo-checks/rules-scripts.md)
- [The i18n rules](repo-checks/rules-i18n.md)
- [The infra rules](repo-checks/rules-infra.md)
- [coverage-floors](repo-checks/coverage-floors.md)
- [excuses](repo-checks/excuses.md)
- [untested-logic](repo-checks/untested-logic.md)
- [adrs and dependencies](repo-checks/adrs.md)
