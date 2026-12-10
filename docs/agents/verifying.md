# Where a check runs: your container, or CI

The checklist is the **verify** skill ([SKILL.md](../../.claude/skills/verify/SKILL.md)). This is
why each line is local or CI's.

## Run locally: anything you can scope to the change

Everything on the checklist is scoped to your diff; that is the whole test for "local".

## The unit suite's projects

`src/test/projects.ts` assigns each test file to a Vitest project (`db`, `ui`, `lib`, `guards`,
`scripts`, `node`). A project shortcut (`pnpm test:db`, `test:lib`, …) is a sweep after changing a
shared helper, not a substitute for verification; `test:db` takes minutes. A `lib` test that leaks
state fails order-dependently: `pnpm test:lib --sequence.shuffle` reproduces it.

## The guards that live in files you will never edit

Four coverage guards assert over `src/db/schema/` from files nothing you edit selects (the list is
step 3 of the verify skill). After any edit under `src/db/schema/`, even one column, run them by
path. Do not reach for `vitest related` instead mid-iteration: a schema diff selects the whole
suite.

## The pre-push gate

Nothing refuses a `git push`; CI is the gate and a red run is fixed forward. `pnpm verify --push`
is an optional local run against the layer below: regen and a clean tree, lint, typecheck,
`check:repo`, the `guards` project, the whole unit suite, then the Playwright specs and light-mode
captures `pnpm verify --plan` selects. It stops at the first red step. `E2E_WORKERS` overrides its
worker count. Budget about 1.4 times the recorded CI time plus three minutes for a cold build.

A green run ends with **"Not run here"**: what it left to CI. Report "verify --push green", never
"all tests pass locally".

### The quick run, and fixing forward

`pnpm verify --push --quick` is the run a push expects: the static steps above, selected units, and
a replay of this branch's last red CI run. CI is the first to run the browser for most pushes, and
a red job is the next commit on the same layer, worked as soon as it comes back. Use the full run
when the browser's answer is worth an hour before CI's.

### Why a spec times out here and not on CI

The per-test `/api/test/reset` costs 4 to 6 s of server CPU in a cloud container and is billed to
the test's 15 s budget. A local timeout in a spec that pays a reset and a long walk, with no other
error before "Test timeout of 15000ms exceeded", is this container's CPU: check the trace's
`Before Hooks` step (past 6 s, it is this), do not raise the timeout, and do not widen
`e2e/global-setup.ts`'s warm-up list. The fix that would move it is a cheaper reset.

### A red run on this branch

`verify --push`, in both modes, reads this branch's latest finished CI run and, when red, replays
the unit files, Playwright specs and capture titles it names. A red visual capture shard is a
functional failure (a heading gone, a timeout), not a pixel diff: fix the capture and reg-suit
follows. A red job that names no file (Build, say) prints its run's link: read its log before
pushing. It fails open when GitHub cannot answer.

### A red base

`verify --push` reads the layer below's latest CI first. Still running: if it goes red, this layer
is red with it. Red: the full run replays the base's named failures and refuses on them; a red job
naming no file is refused until you read its log and name the files with
`pnpm verify --push --base-red <file…>`. A quick run only warns. Red from scheduled or
manually-run workflows (CodeQL, Simulate a day, Follow-ups) is not inherited.

The fix for a red base goes where the break is while that layer is open (its owner, through the
coordinator), or rides in this layer when it cannot wait; nothing is pushed red on purpose.

## Push and read CI: anything whole

`pnpm check`'s unit phase, the whole unit suite, `next build`, the whole `e2e/` suite and the
visual run belong to CI. Run serially in one container they take far longer and starve the dev
server, focused specs and every parallel session on the box.

To refresh the duration files by hand from a container that cannot download artifacts, save each
shard's job log and run `node scripts/merge-test-durations.mjs <logs…>` or
`node scripts/e2e-durations.mjs merge <logs…>`.

**The PR is the instrument, not the trophy.** Open it before it is green when that is the fastest
way to learn what is broken; name in the body what you have and have not run, and work what comes
back. **A red PR is a PR you are still driving**: the licence to push before green is a licence to
find out, never to walk away.

### The fast lane: an early browser answer

A red `Fast lane` check is the same failure the Playwright shards will report; start on it without
waiting for them. It decides nothing itself.

### This layer plus main

On a stacked PR, `This layer plus main` merges main's tip into the head and runs the migration
graph, typecheck and `check:repo`. It is not part of `CI result`, but a red check is a break the
layer will meet on main: fix it now.

### The weekly CI health check

`node scripts/ci-health.mjs --days <n>` reports CI health by hand (`--file-issue --dry-run` shows
what it would file). The dependency audit stays weekly, not per pull request, until main passes it.

## Neither: the tracker scan

`pnpm check:follow-ups` runs daily, not on a PR. Run it yourself before filing an issue by hand
(`--body <path>`, no network) and before pushing a change that deletes or renames a path an open
issue's `Touches:` line names.

## Reading CI: verify the available transport

Use a connected GitHub plugin when available, otherwise authenticated `gh api` or the repository
tracker. Probe once with a read-only request. Git transport success does not establish API access.
Report an unavailable transport instead of parsing its error body as an empty successful response.

A watch exits on positive evidence: a named check on the expected commit reports a terminal
conclusion. Cancellation, missing jobs, API errors and stale commits never count as green. Prefer
a host subscription; otherwise use a bounded watch with failure and timeout exits. The creator
stops it and records its run ID in the durable task state.

## The rehearsal a machine runs every night

`pnpm simulate:day` runs nightly, never on a PR. Run it by hand after a change touching more than
one stage of the day (booking transaction, waiver, counter, manifest, closing block, recap), and
read `simulation/day.md`, not the runner's output
([testing.md](../engineering/testing.md#the-one-day-simulation)).

## One validated push per round

Each push cancels the CI run of the push before it, against a concurrency cap every branch shares.
Push once per round, when the round's work is in.

## The one thing CI cannot answer

Whether the surface looks right. Take screenshots with `node scripts/screenshot.mjs <path…>`, or
tile every route with `node scripts/contact-sheet.mjs`; light only unless the work is about colour
(`screenshot.mjs --both`; H-20260925-many-colour-schemes-check). CI's visual diff says a pixel
*moved*, never that it is better. See **design-review** and **visual-triage**.

## What a focused `pnpm e2e` run does and does not reset

`/api/test/reset` restores the `blue-mantis` fixture's **schedule** before each test, but not the
shop's **configuration** (`RESET_KEEPS` in `src/db/people/delete-path-coverage.test.ts`), which
leaks into whatever spec runs next in that worker. **A test that writes shop-wide settings takes a
shop of its own** via the `privateShop` fixture (`e2e/fixtures.ts`); never a `finally` that puts
the setting back. Set `E2E_BASE_PORT` to move the worker-server port block.

## Local incremental unit loop

`pnpm test <file> --since-last-run` reruns only tests whose recorded dependencies changed since
the last run in this checkout. It misses raw filesystem reads, edits that keep modification times,
and environment or database changes, so it is iteration feedback, never verification: run the
focused test unconditionally to validate a fix or a flake. Keep the Vitest cache local to the
checkout ([evaluation](../engineering/test-incremental-evaluation.md)).
