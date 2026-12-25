# pstack in this repository

[pstack](https://github.com/cursor/plugins/tree/main/pstack) is Lauren Tan's (poteto's) skill set. It
is vendored into `.agents/skills/` like the other upstream skills, because a cloud session does not
load a marketplace a repository declares. Read this page once per session before following a pstack
skill. It takes the place of pstack's own Claude Code adapter.

**When Aaron says "poteto mode" or names a pstack skill, read that skill's `SKILL.md` and follow it.**
Every pstack skill carries `disable-model-invocation: true`: it costs no context until asked for, and
the Skill tool refuses it, so open the file. Nothing here makes poteto mode the default.

## This repository's rules win

`AGENTS.md`, `.claude/rules/` and [working-rules.md](working-rules.md) override pstack. Where they
meet:

| pstack says | Do this instead |
| --- | --- |
| Delegate all code-writing; use an arena or a swarm whenever several shapes are possible | Build in the main loop. A subagent is for a big input, independent parallel parts or a fresh review, at most three at once. Run **arena**, **swarm** or an autopilot playbook only when Aaron names it, inside the same cap |
| Default panels that include Fable and Gemini | Never Fable unless Aaron names it, and there is no Gemini. See [Models](#models) |
| PR title `type(scope): subject`, a body with its own headings and at most 40 lines | A plain-sentence title and every section of `.github/pull_request_template.md`; CI refuses a body without them. Keep each section brief |
| A worktree off trunk, independent PRs, land bottom-up one at a time | The **stacked-prs** skill: related work stacks, CI runs on the top layer, a red stack is fixed from the top. Merging is Aaron's unless he asked for the merge or for auto-merge |
| Ticket updates, team chat and other external actions proceed without asking | Issues and PRs in this repository proceed. A message to anyone outside it, or a change to production, waits for Aaron |
| Never ask; decide and move on | The same for anything reversible. A human-owned call is filed as [issue-tracker.md](issue-tracker.md) says |
| `/deslop`, `control-ui`, `control-cli` from `cursor-team-kit` | Not installed. Reread the diff against the **engineering-principles** skill; drive the app with **run** and **e2e-and-visual** |
| Generate a `verify-<app>` skill | **verify** and **run** exist: extend them |
| **tdd** lets a bug fix skip its test when one is impractical | A bug fix always starts with a failing test, at the cheapest layer in [testing.md](../engineering/testing.md) that can show the bug |
| Comment exceptions listed by Comment Sicko | `.claude/rules/comments.md` decides; `pnpm check:repo comments` holds it |
| **unslop** and **technical-writing** for prose | Yes for docs, PRs and replies. Copy a diver or a shop reads follows `docs/design/brand.md` and the **brand-voice** skill |
| Prune worktrees and simulators with `rm -rf` | `pnpm agent:gc --apply`, and only checkouts and processes your own session made |
| Write a new skill or rule into `.cursor/` | `.agents/skills/<name>/`, a link in `.claude/skills/` and a row in `skills-lock.json`. A rule goes in the matching `.claude/rules/` file, never as a table in `AGENTS.md` |
| Edit a pstack skill after **reflect** or **correct** | Put the lesson in one of this repository's own skills, a guard or a type. A pstack skill is upstream's |
| Keep `decisions.tsv` in the work directory | Keep it at `.agent-out/decisions/<run>.tsv`, which git ignores, and hand Aaron the file at the end. The **backlog-routine** skill always keeps one |

A safety-critical or security-sensitive change still needs its `dive-domain-expert` or
`security-reviewer` run. An **interrogate** verdict does not replace the receipt.

## Tools

| Cursor | Claude Code |
| --- | --- |
| `Task` | `Agent` |
| `AskQuestion` | The question tool the session offers, or plain text |
| A todolist | The session's task list or checklist |
| Run another pstack skill (`/name`, "the **name** skill") | Read `.agents/skills/<name>/SKILL.md` |
| `generalPurpose` | `general-purpose` |
| `readonly: true` | `Explore`, with "do not edit files" in the brief |
| `environment: "cloud"` | `isolation: "worktree"`, naming the commit to check out |
| `environment`, `run_in_background` or `cloud_base_branch` otherwise | Leave out; name the branch in the brief |
| `resume` | A fresh agent, with the earlier result in its brief |
| `gh pr …` | `gh api` in a cloud session, where GraphQL is refused. The **poteto-mode** PR watcher needs GraphQL and Bun: in the cloud, subscribe to the PR instead |
| `/loop`, a heartbeat | The session's own scheduled wake-up. Never a sleep in a turn |
| Transcripts under `~/.cursor/projects/` | `~/.claude/projects/<slug>/`, this workspace's folder only |

Skip what only Cursor has (Automations, Bugbot, cloud agents, `create-skill`, `/visualize`), say so in
one line and go on.

## Models

pstack reads its models from `~/.cursor/rules/pstack-models.mdc`. That file does not exist here; this
table is the answer, and a model Aaron names for a thread wins.

| Role | Model |
| --- | --- |
| Feature, refactoring, bug fix, perf, hillclimb, judgment, prose | Opus |
| Swarm workers, routine or mechanical edits, triage, content | Sonnet |
| Arena runners, interrogate reviewers | One Opus and one Sonnet |
| Arena cross-judge, "another vendor's model" | A fresh Opus agent. Say that the judge is from the same vendor |

Spawn `poteto-agent` and `comment-sicko` by those names, with no `pstack:` prefix.

## What was left out, and updating

Vendored from `harness/pstack/claude-code` at version 0.15.51, commit
`3f7f415a493a0d5d42c8a178469f0146e8e7f6a1`. pstack ships no hooks and no MCP servers. Each skill gained an
`agents/openai.yaml`, which keeps Codex from loading it unasked. Left out:

- **setup-pstack**: it writes a model file to one machine; the table above replaces it.
- **make-bot-ui**: it builds pages for Cursor's Grok bots.
- The test suites of the **statechart** and **poteto-mode** scripts, and the guide's pictures.

The guide is in `.agents/skills/poteto-help/guide/`. To update, read the upstream diff from the commit
above, copy it over, and point each skill back at this page: `pnpm check:repo agents` names every skill
that still points at upstream's adapter.
