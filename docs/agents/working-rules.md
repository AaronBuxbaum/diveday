# What AGENTS.md's one-liners leave out

AGENTS.md states the rules; this page holds only what a line there cannot carry, and repeats none of
it. A refused command names its own fix.

## Sources of truth

`AGENTS.md`, `.claude/rules/`, `docs/`, scripts and tests are the source of truth;
provider-specific folders are adapters and must not add unique requirements. Route-map rows
AGENTS.md leaves out are in [route-map.md](route-map.md).

## Context economy

- Redirect a long run to a scratchpad file, not beside the checkouts, and read the failing part.
- `scripts/guard-bash.mjs` and `scripts/guard-read.mjs` refuse the rest under Claude Code. Another
  provider, or a session whose `pnpm agent:doctor` says a hook is not running, follows AGENTS.md's
  lines by hand.

## Commands

| Command | What |
| --- | --- |
| `pnpm dev` | dev server at localhost:3000. Wait for **`dev: serving … — warmed in Ns`**, not Next's `✓ Ready`. One per checkout; `--port` does not buy a second (the **run** skill) |
| `pnpm lint`, `pnpm typecheck`, `pnpm test <file>`, `pnpm verify --plan`, `pnpm verify --push`, `pnpm e2e <spec>`, `pnpm check` | the **verify** skill; what runs where: [verifying.md](verifying.md) |
| `node scripts/agent-evals.mjs` | the agent eval's outcome score ([evals/README.md](../../evals/README.md)); `--recorded` is free, `--run base=… head=…` costs real sessions: run it after changing agent instructions |
| `pnpm check:repo env` / `pnpm env:manual` | configuration; see `.claude/rules/infra.md` |
| `pnpm guards:stale` | guards idle 90 days; every guard: `node scripts/check-repo.mjs --list`, write-ups in [repo-checks.md](repo-checks.md) |
| `pnpm check:follow-ups` | open `needs-triage` issues still actionable ([issue-tracker.md](issue-tracker.md)) |
| `pnpm formal` (`--deep`) | every order concurrent seat sales can meet in, checked in a model (**verify-seat-races**) |
| `pnpm gates` | report: human-decision ages, `in-progress` claims (**live** / **stale** / **unverifiable**), open `needs-triage` issues. Nothing it reports is an agent's to close |
| `pnpm agent:health` | report: what the agent environment costs and covers |
| `pnpm db:reset` | clear the dev PGlite database |

## Parallel work

- An open PR or a live claim that overlaps yours: pick another slice, or coordinate in that thread.
- **Create a worktree from the shell** (`git worktree add -B <branch> <path> <base>`).
  `.claude/settings.json` denies `EnterWorktree`, whose permission prompt parked the thread.
- **Retire the checkouts you make.** When your work is merged or handed over, `git worktree
  remove` yours; `pnpm agent:gc --apply` removes every idle, pushed, clean checkout.
- A thread that needs another model is a fresh thread with a state note
  (H-20261014-no-mid-thread-model).
- ADR ids are `YYYYMMDD-short-slug`, human decisions `H-YYYYMMDD-slug`; never
  the next integer. Split by vertical slice or non-overlapping paths.
- What stacks and what cuts from `main`: the **stacked-prs** skill.
- **Push less often.** A push cancels the PR's run in flight. Batch fixes into one push, hold a
  layer's push until the layer below is green, and push a stack cascade once.
- Before fixing a failing or flaky test, search open PRs for one touching the same spec or test;
  coordinate there instead of pushing a competing fix.
- A thread with parallel layers steers: it reads each worker's result file rather than the tree, and
  leaves CI logs and visual triage to a worker too.

## Delegating

- **Scale the effort to the task.** One file: no plan, no subagent. Multi-file: a plan first.
- **The main loop is the default.** Delegate only when the input would bloat the context (long
  logs, CI output, screenshots, a many-file sweep), the parts are independent and parallel, or an
  independent read is the point (reviewer agents). "It is a different area" is not a reason.
- Steps that chain on each other's output stay in one context. A finding the agent must *experience*
  (friction, a confusing flow) is reported by the agent that experienced it.
- **A procedure is a skill, not an agent.** New know-how goes into `.agents/skills/`. A new
  `.claude/agents/` definition is only for a read that needs a fresh, unanchored context, and needs
  an owner, a narrow tool list and a compact output.
- **Route cheap work to a cheap model.** Scouting and search go to the read-only `Explore` agent;
  shell commands and file output go to an execution-capable worker. Design, judging and
  safety-critical code stay on the main model.
- **Check the budget before fanning out.** A coordinator that can read `rate_limit_info` does so:
  at the warning status, one thread at a time; when rejected, no worker.

## Hard rules

- When you kill a producer, stop its watcher too.
- **A red PR you have stopped driving is not fine**: open one before green when that is the fastest
  way to learn what is broken, say in the body what you ran and did not, and keep driving it.
- **What to file, and as what**: [issue-tracker.md](issue-tracker.md)'s "Filing a follow-up".
- **Quarantine**: only a **proven** flake (failed and passed on one sha with no code change, or failed in the nightly flake hunt)
  may be quarantined instead of fixed
  ([testing.md](../engineering/testing.md#what-runs-when)'s "Flakes"; `check:e2e-hygiene`).
- **A pushed PR is not done until its review threads are answered.** Each open thread ends **fixed** (push, reply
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
