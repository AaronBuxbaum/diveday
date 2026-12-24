# The session hooks, and why each one exists

`.claude/settings.json` wires these scripts into a Claude Code session. A refusal names the correct
form; read a section only for the escape hatch, or to change a hook.

Every hook keeps three properties:

- **It fails open.** An unparseable payload, a missing binary, a timeout or its own bug exits 0. A
  `Stop` hook honours `stop_hook_active`, so it blocks at most once.
- **A refusal names the correct form.** The "leaves alone" cases in each script's test matter as
  much as the refusals.
- **Every subprocess is bounded** through `scripts/subprocess.mjs`.

A session runs the hooks of the checkout it started in, as they stood at its start: a hook added
in a worktree runs for nobody until that checkout has it and a new session begins.
`pnpm agent:doctor`'s "hooks checkout" row names each hook this checkout wires that the session
does not run. `pnpm check:repo agents` holds the table below to `.claude/settings.json`, both ways.

## The events, in the order a session meets them

| Event | Script | What it does |
| --- | --- | --- |
| `SessionStart` | `scripts/session-context.mjs` | fetches, fast-forwards a safe main checkout, prints checkout state and the doctor's summary; after compaction, the reminders a summary drops; fixes Node on PATH; in a cloud container, installs stale or missing dependencies |
| `UserPromptSubmit` | `scripts/session-context.mjs --prompt` | one line: branch, uncommitted, unpushed, stack position, open pull requests; on the first prompt, last session's hook refusals and a papercut prompt for a rule that refused three times this week |
| `PreToolUse` on `Bash` | `scripts/guard-bash.mjs` | refuses command shapes this repository has been burned by, naming the right form; adds a quiet reporter to a focused test run |
| `PreToolUse` on the GitHub MCP's pull request create/update | `scripts/guard-pr-body.mjs` | refuses a body CI's `check-pr-body.mjs` would refuse |
| `PreToolUse` on `Read` | `scripts/guard-read.mjs` | refuses a generated artifact and a whole-file read of a large source file |
| `PreToolUse` on `Write`/`Edit`/`NotebookEdit` | `scripts/guard-reviewer-writes.mjs` | Refuses `security-reviewer` and `dive-domain-expert` any path but a `*.review.test.*` (the input's `agent_type`) |
| `PostToolUse` on `Edit`/`Write` | `scripts/format-touched.mjs` | Biome over the touched file; hands back what safe fixes could not clear |
| `PostToolUse` on `Edit`/`Write` | `scripts/sibling-test.mjs` | Runs `foo.test.*` and `foo.<case>.test.*` beside an edited `foo` (or an edited test) in the projects with no database or browser; hands back a failure |
| `PostToolUseFailure` on `Bash` | `scripts/explain-failure.mjs` | attaches the known answer to a failure the debug skill explains |
| `Stop` | `scripts/stray-processes.mjs` | reports background shells alive past ten minutes, orphaned dev/test processes, and files written beside the checkouts |
| `Stop` | `scripts/unfinished-promises.mjs` | blocks a closing message that promises work while the tree is dirty, unless it ends on a question, one claiming all tests pass locally, and a "Waiting on Aaron" block with a call missing its pick, evidence or risk, or carrying a hash, a path or code (`owner-catch-up.mjs`) |
| `Stop` | `scripts/unpushed-work.mjs` | in a cloud container, blocks an ending with commits on no remote branch |
| `SubagentStop` | `scripts/stray-processes.mjs` | the same report for a subagent's shells |
| `SubagentStop` | `scripts/save-review-receipt.mjs` | saves a receipt reviewer's report under `.agent-out/reviews/`, or sends it back once ([review-rubric.md](review-rubric.md)) |
| `SessionEnd` | `scripts/stray-processes.mjs --kill` | reaps this session's own shells and orphans |

## `session-context.mjs` — the state a session would otherwise spend tool calls on

Opt-outs: `DIVEDAY_SESSION_FETCH=0` (startup fetch), `DIVEDAY_SESSION_FASTFORWARD=0` (fast-forward
of the main checkout to `origin/main`), `DIVEDAY_OPEN_PULLS=0` (open-PR count),
`DIVEDAY_SCHEDULED_RUNS=0` (failing scheduled workflows in the doctor's summary).

The fast-forward only runs on the main worktree, detached or on `main`, clean, with nothing
`origin/main` lacks. Every session in the container runs its hook scripts from that checkout, so
a fast-forward changes what other running sessions' hooks execute from their next call.

Refusals are logged to the gitignored `.claude/.hook-log`; if a guard fought you, file a papercut
([papercuts.md](papercuts.md)).

## `guard-bash.mjs` — command shapes this repository has been burned by

The refusal names the fix. Escape hatch for a deliberate whole-suite run:
`DIVEDAY_ALLOW_WHOLE_SUITE=1` in front of the command. Heredocs and quoted strings are blanked before
matching, so a message that *mentions* a refused shape passes. A focused `pnpm test <file>` or
`pnpm e2e <spec>` with no reporter gets `--reporter=dot`/`line` written in.

The settings deny the GitHub MCP's `cancel_workflow_run`; cancel your own pull request's run with
`gh run cancel <id>`, which this hook checks is not a `push` run on `main`.

There is no push guard: a plain `git push` works, CI is the gate, and a red run is fixed forward.

## `guard-pr-body.mjs` — the body CI reads, checked before it is sent

Checks only a pull request whose head is the branch checked out here; fails open on everything else.

## `guard-read.mjs` — the context-economy rule at the Read tool

An explicit `offset` or `limit` is always allowed. Markdown and files outside the repository are
exempt.

## `format-touched.mjs` — the lint finding arrives with the edit that caused it

Silent for a file Biome declines (`drizzle/`, canvases, a deleted file).

## `sibling-test.mjs` — the unit test's answer arrives with the edit

Bounded at 20 seconds and silent on a timeout; a database or component test is left to `pnpm test <file>`.

## `explain-failure.mjs` — a signpost attached to a known failure

Add a signature when a documented failure has caused a diagnostic spiral twice; keep the answer to
one or two sentences.

## `stray-processes.mjs` — the process table is the only honest check

`TaskList` can miss a live shell; this reads the process table. `--list` reports without the
non-zero exit; `--kill` reaps only this session's shells and orphans.

One habit no hook enforces: when you kill a producer, stop its watcher too.

## `unfinished-promises.mjs` — a queue in a closing message is not a queue

The good endings: do it now, file it as an issue, or hand it over. A block re-prompts at full
context, so answer it with one tool call or one sentence.

## `unpushed-work.mjs` — a commit on an ephemeral disk is not saved

A cloud container's disk is reclaimed; an unpushed commit goes with it. On a detached HEAD,
`git switch -c` a branch before pushing. A session with a reason not to push says so in its closing
message.

## What is deliberately not a hook

- **A pre-commit formatter**: CI's lint job catches what reaches the index another way.
- **A typecheck after every edit**: too slow; `pnpm typecheck` runs before a commit.
- **A locale check after editing a bundle**: the pair is edited in sequence; run `pnpm check:repo locale`
  when both are done.
- **Blocking a ranged `Read` or an overridden Bash command**: the guards make the cheap path the
  default, not argue with a decision.
- **Anything at `PreCompact`/`PostCompact`**: their output does not reach the conversation;
  post-compaction reminders go through `SessionStart`.
