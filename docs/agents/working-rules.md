# AGENTS.md's commands, context economy, parallel work, delegation and hard rules, in full

Each AGENTS.md one-liner points here. A rule changed here is changed in AGENTS.md's one-liner in
the same commit. A refused command names its fix; this page holds what no hook or guard enforces.

## Sources of truth

`AGENTS.md`, `.claude/rules/`, `docs/`, scripts and tests are the source of truth;
provider-specific folders are adapters and must not add unique requirements. Route-map rows
AGENTS.md leaves out are in [route-map.md](route-map.md).

## Context economy

- Read `foo.test.ts` before `foo.ts`: tests are the contract.
- Redirect a long run to a scratchpad file, not beside the checkouts, and read the failing part.
- Under Claude Code, `scripts/guard-bash.mjs` and `scripts/guard-read.mjs` refuse the rest, each
  naming the right form: a whole-suite run, a generated or big file read whole, a long run piped
  through `tail` or `head`, args after a literal `--`, a bare `git stash`. Another provider follows
  AGENTS.md's lines as written, and so does a session whose `pnpm agent:doctor` says a hook is not
  running.

## Commands

| Command | What |
| --- | --- |
| `pnpm dev` | dev server at localhost:3000. Wait for **`dev: serving … — warmed in Ns`**, not Next's `✓ Ready`. One per checkout; `--port` does not buy a second (the **run** skill) |
| `pnpm lint`, `pnpm typecheck`, `pnpm test <file>`, `pnpm verify --plan`, `pnpm verify --push`, `pnpm e2e <spec>`, `pnpm check` | the **verify** skill; what runs where: [verifying.md](verifying.md) |
| `pnpm lint:fix` | Biome autofix |
| `pnpm agent:doctor` | environment problems, each with its fix |
| `node scripts/stack-map.mjs` | the stack HEAD is in (`--json` for a machine) |
| `node scripts/agent-evals.mjs` | the agent eval's outcome score ([evals/README.md](../../evals/README.md)); `--recorded` is free, `--run base=… head=…` costs real sessions: run it after changing agent instructions |
| `pnpm check:repo env` / `pnpm env:manual` | configuration; see `.claude/rules/infra.md` |
| `pnpm check:repo` | every static guard; write-ups in [repo-checks.md](repo-checks.md). `--list` (on `node scripts/check-repo.mjs`) prints the index; `pnpm guards:stale` lists guards idle 90 days |
| `pnpm check:follow-ups` | open `needs-triage` issues still actionable ([issue-tracker.md](issue-tracker.md)) |
| `pnpm check:repo context-budget` | the always-loaded word budget, fixed limits |
| `pnpm check:repo <name>` | one guard alone, with any flags after it |
| session hooks (`.claude/settings.json`) | [session-hooks.md](session-hooks.md) |
| `pnpm formal` (`--deep`) | every order concurrent seat sales can meet in, checked in a model (**verify-seat-races**) |
| `pnpm gates` | report: human-decision ages, `in-progress` claims (**live** / **stale** / **unverifiable**), open `needs-triage` issues. Nothing it reports is an agent's to close |
| `pnpm agent:health` | report: what the agent environment costs and covers |
| `pnpm build` | production build |
| `pnpm db:generate` | a Drizzle migration after editing `src/db/schema/` (the **schema-change** skill) |
| `pnpm db:reset` | clear the dev PGlite database |
| `node scripts/screenshot.mjs <path…>` | phone/desktop PNGs of a page on a running `pnpm dev` |
| `pnpm visual` | visual captures against the S3 baseline; triage from the CI report |

## Parallel work

- Other sessions share this working directory and may have uncommitted, staged or mid-rebase
  work. Read the prompt's branch and dirty count before touching shared tree state.
- **Claim the issue before you start** ([issue-tracker.md](issue-tracker.md)'s "Claiming an
  issue"); clear the label when you finish or stop.
- Before non-trivial work, read the open PRs **and** `pnpm gates`' "Claimed — in flight". Overlap
  → pick another slice or coordinate in that thread. A **stale** claim is a dead session: take
  the work and clear the claim.
- **Create a worktree from the shell** (`git worktree add -B <branch> <path> <base>`).
  `.claude/settings.json` denies `EnterWorktree`, whose permission prompt parked the thread.
- **Retire the checkouts you make.** When your work is merged or handed over, `git worktree
  remove` yours; `pnpm agent:gc --apply` removes every idle, pushed, clean checkout.
- **Never switch a live thread's model** (it drops the prompt cache); start a fresh thread with a
  state note (H-20261014-no-mid-thread-model).
- Use a unique branch slug and open a draft PR early; state owned paths, expected schema changes
  and planned ADR ids. ADR ids are `YYYYMMDD-short-slug`, human decisions `H-YYYYMMDD-slug`; never
  the next integer. No branch-local reservation ledgers. Split by vertical slice or
  non-overlapping paths, and trial-merge the target before calling work complete.
- **Stack related work, across threads, with `gh stack`** (ADR 20261105-gh-stack-is-the-stack;
  Aaron, 2026-12-19): work that depends on an open layer, or shares a file with the open stack,
  cuts from the newest open branch, any thread's. Work whose files `node scripts/stack-map.mjs`
  (run in a checkout of the stack's top) shows disjoint from every layer cuts from `main`, as does
  a fix that must merge now; in doubt, stack. The mechanics are the **stacked-prs** skill. Give
  each stacked PR body its position line. A red top is fixed from the top.
- **Push less often.** A push cancels the PR's run in flight. Batch fixes into one push, hold a
  layer's push until the layer below is green, and push a stack cascade once.
- Before fixing a failing or flaky test, search open PRs for one touching the same spec or test;
  coordinate there instead of pushing a competing fix.
- **A thread builds one layer itself; parallel layers go to fresh workers.** A single layer or
  small change is built in the thread that understands it. When the work has independent layers,
  or would push the thread past about 150k tokens, the thread steers: it hands each layer to a
  fresh worker with a spec from [spec-template.md](spec-template.md), reads the worker's result
  file rather than the tree, and leaves CI logs and visual triage to a worker too. Past about 150k
  tokens, write a state note (done, in flight and where, next step) and retire.

## Delegating

- **Scale the effort to the task.** One file: no plan, no subagent. Multi-file: a plan first.
  Cross-area: at most three parallel subagents, each given an objective, an output format and a
  boundary (the paths it may read or change).
- **The main loop is the default.** Delegate only when the input would bloat the context (long
  logs, CI output, screenshots, a many-file sweep), the parts are independent and parallel, or an
  independent read is the point (reviewer agents). "It is a different area" is not a reason.
- **Split by context, never by problem type.** Steps that chain on each other's output stay in one
  context. A finding the agent must *experience* (friction, a confusing flow) is reported by the
  agent that experienced it.
- **A procedure is a skill, not an agent.** New know-how goes into `.agents/skills/`. A new
  `.claude/agents/` definition is only for a read that needs a fresh, unanchored context, and needs
  an owner, a narrow tool list and a compact output.
- **Route cheap work to a cheap model.** Scouting and search go to the read-only `Explore` agent;
  shell commands and file output go to an execution-capable worker. Design, judging and
  safety-critical code stay on the main model.
- **Check the budget before fanning out.** A coordinator that can read `rate_limit_info` does so:
  at the warning status, one thread at a time; when rejected, no worker.
- **A worker hands back a path**: its full result in a file (scratchpad, or `docs/` when it is the
  deliverable), plus at most ten lines.

## Comments

The rule is `.claude/rules/comments.md` (`pnpm check:repo comments`).

## Hard rules

- **A background job you start is yours to end**: `node scripts/stray-processes.mjs --list` reads
  the process table, which Claude Code's task tools do not. When you kill a producer, stop its
  watcher too.
- **Verify before commit; CI runs anything whole.** The checklist is the **verify** skill; the
  split is [verifying.md](verifying.md). Nothing gates a push: CI is the gate, and a red run is
  fixed forward. Push once per round. Open the PR before green when that is the fastest way to
  learn what is broken, say in the body what you ran and did not, and keep driving it — a red PR
  you have stopped driving is not fine. Never report unverified work as done, and *look at* UI you
  changed.
- **A thought you don't act on goes in the tracker or the PR, never only in your closing
  message.** A bug, safety gap, or human-only decision: a `needs-triage` issue
  ([issue-tracker.md](issue-tracker.md)'s "Filing a follow-up"), its number in the PR description,
  written for a reader with none of your context and ending in a pasteable prompt. An idea with a
  concrete first step: an `idea` issue (`file-follow-up.mjs --idea`). Anything else: a bullet in one
  "Notes" PR comment. This never replaces the work you were asked to do, a failing test is never a
  follow-up, and someone else's entry is never a drive-by.
- **A failing or flaky test is part of the work, even when unrelated.** Fix it before calling the
  work done; never skip it, widen a timeout, or leave it red. Check **Parallel work** for an
  in-flight fix first. Only a **proven** flake (failed and passed on one sha with no code change,
  or failed in the nightly flake hunt) may be quarantined instead
  ([testing.md](../engineering/testing.md#what-runs-when)'s "Flakes"; `check:e2e-hygiene`).
- **A pushed PR is not done until visual diffs are accounted for.** Review every diff image
  against what the code explains; approving an intentional change means saying in the PR *why*
  the pixels moved. See **visual-triage**.
- **A pushed PR is not done until its review threads are answered.** Read them before calling the
  work done and whenever you return to a branch. Each open thread ends **fixed** (push, reply
  naming the commit), **declined** (the reason; a nitpick contradicting a written rule is declined
  by naming the rule), or **filed** (the issue number in the thread). Reply on the thread, resolve
  only what you acted on, leave a question open. Without `gh`, use the GitHub MCP's
  `pull_request_read` (`get_review_comments`), `add_reply_to_pull_request_comment` and
  `resolve_review_thread`. No comments does not mean reviewed clean, and a bot's comment is never
  automatically right.
- **A new feature a shop could run without gets a Features switch (default on), or a `core`
  entry saying why not**, recorded in `src/lib/shop-setup/feature-coverage.ts`. The switch is a
  `shops` boolean in `SHOP_FEATURES` with a row on Settings → Features; off hides every door to it
  and deletes nothing, and every entry point (nav, ⌘K, Today rows, emails, crons, public pages)
  reads the same column.
- **New runtime dependency → ADR. New domain concept → glossary. Invalidated doc → fixed in the
  same PR.**
- **Safety-critical surfaces** (manifests, roll call, readiness and cert gating, medical flags and
  the waiver state they are read from, nitrox fill authorization and the prep list's air/nitrox
  split, erasure) get boring code, failure-path tests, and **one `dive-domain-expert` run framed
  as a dock operator**: the boat is leaving, the count is called, the diver is at the rail, what
  does this code let happen? Its report is a receipt ([review-rubric.md](review-rubric.md)).
  Waiver tests and fixtures need the review too. Whether a change "only moves layout" is the
  author's judgment. No adversarial second run; a defense-in-depth finding is closed with a
  one-line reason (`.claude/rules/ux-over-hardening.md`).
- **Security-sensitive changes** (auth/authz, token flows, rows holding personal or medical data,
  export/import) get a `security-reviewer` run before merge; it reports only what another shop or
  the public could do today.
- **A rule you loosen, you say so** in a `## Rules changed` section
  ([referee-edits.md](repo-checks/referee-edits.md)). A guard that no longer fits is changed or
  deleted, never worked around, never kept to satisfy itself.
- **Layout**: domain logic in `src/lib/` or a feature module; routes in `src/app/` stay thin.
- **Tests travel with behavior.** New features get happy-path and important failure-path tests;
  bug fixes begin with a failing regression test. Which layer:
  [testing.md](../engineering/testing.md#how-a-change-decides-its-tests); the browser floor is its
  [critical journeys](../engineering/testing.md#critical-journeys).
- **Copy from a bundle; every sentence earns its place; deletes are soft and say "Delete"; a date
  names its zone; time comes from the clock; a new page ships a `loading.tsx`.** Each is in full
  in the path-scoped rule for its files (`surfaces.md`, `i18n.md`, `db.md`, `domain.md`).
- **There is no legacy. Delete it** (H-20260815-no-legacy): a table nothing writes is dropped, a
  path that only tolerates old rows is deleted, and no backfill, dual-read or version-tolerance
  code is written for pre-pilot data. Its limits and expiry: `.claude/rules/db.md`.
- **Text a human will copy is written unwrapped**, in a document and a chat reply alike
  (`.claude/rules/docs.md`).
- **A turn ends done, filed as `needs-triage`, handed over in as many words, or on a question** —
  never on an intention. More than one item in flight goes in the task list, never in prose.
- **Secrets never enter the repo.** `check-source-text.mjs` refuses the common live-key shapes;
  anything else is your judgment.
