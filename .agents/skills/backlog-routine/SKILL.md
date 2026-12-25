---
name: backlog-routine
description: Work the ready-for-agent backlog unattended, one ticket at a time. Use when asked to run the backlog.
---

# Work the backlog, ticket after ticket

One at a time, from a freshly fetched `main` each time — and stacked on the ticket before it when
that one has not merged yet.

## This does not stop after one ticket

The loop below is a loop. Finishing a ticket is step 9, and step 9 goes back to step 1 — with a
fresh `git fetch`, a look at what CI made of the pull requests already open, a re-read of the queue,
and the next ticket claimed. **A turn that builds one
ticket and then reports has not run this routine.**

It ends in exactly one of these states, and nothing else:

- the queue holds nothing an agent may take — every remaining issue is `ready-for-human`, blocked on
  a human decision, or claimed by a live session;
- something needs the human and cannot proceed without them (a merge, a credential, a call only
  they can make) — say which, and stop;
- the person running it says stop.

"I have opened N pull requests" is not one of them. Neither is "the next ticket would be #764":
either build it or say why you are not.

## The loop

Each step in full, with its commands and incidents: [loop.md](loop.md).

1. **Fetch.** `git fetch origin main` before every ticket, not once per session.
2. **Read what GitHub says about the pull requests you already opened** (REST: `gh api`): checks and review threads. A red check on your own branch is fixed now, on the branch
   that owns the defect (`reg` excepted: explain each diff image). Answer every open review thread:
   fixed, declined with a reason, or filed. An open `automation/durations-refresh` pull request gets
   an empty commit and push to start CI. Once green, name it as ready and stop for the human to
   merge.
3. **Pick** from `ready-for-agent` (REST), skipping `in-progress`; a claim `pnpm gates` reports
   **stale** is free to take.
4. **Refuse the ones that are not yours**: a *Blocked by* a human decision gets `ready-for-human`
   and a comment saying why.
5. **Claim**: `in-progress` and the `## Claim` comment naming this ticket's own layer as `Branch:`.
6. **Check the premise before building it**: reproduce it first; when it does not survive, say so
   in the PR and the issue, and build what the evidence supports.
7. **Cut the branch from the previous ticket's, commit once, open the draft PR** ([stack.md](stack.md)),
   then build it.
8. **Verify**: `pnpm check:repo`, `pnpm lint`, `pnpm typecheck`, the specs `pnpm verify --plan`
   names, then push (CI is the gate); look at every surface you changed; read each visual
   diff against its image (`pnpm visual:report --commit <sha>`).
9. **Finish the PR** (body, position line, diff explanation, a `## How` line per row of this
   ticket's decision log, `Closes #n` under "## Follow-ups filed"), `gh pr ready` it, and **go back to step 1** without summarising or asking.

## The decision log

Aaron reads the log instead of the code, so one log covers the whole run, whatever its branches. Its
format and its closing audit are the **show-me-your-work** skill's: read
`.agents/skills/show-me-your-work/SKILL.md` before the first ticket. Here:

```sh
.agents/skills/show-me-your-work/scripts/log.sh .agent-out/decisions/backlog-<YYYY-MM-DD>.tsv \
  "#<ticket>" "<what you decided>" "<why>" "<evidence: a path, a command or a URL>" "<result>"
```

- **Log a decision when you make it alone**: a ticket picked or skipped, a premise rejected, a scope
  cut, a reviewer finding declined, a layer finished or reverted. A step that cannot be undone says so
  in its result.
- **Audit it yourself before you hand back**, against what this run did; a wrong row gets a new row.
  Skip that skill's second-model review: this routine spawns no subagent for it.
- **Hand it over.** `.agent-out/` is lost with the container: attach the file to the closing message
  (in a project thread, copy it to `/mnt/project-files/decisions/` first), or paste its rows there
  as a table.

## Reference

- [loop.md](loop.md) — every step in full: the REST commands, the durations-refresh PR, reading review threads, refusing human-blocked tickets, checking the premise.
- [stack.md](stack.md) — cutting each ticket's branch from the previous one, the PR body's position line, visual reports on a stack, *When a stack is the wrong shape*, and *When a lower layer goes red*.

## What ends a turn

Done, filed, or handed over — never an intention (AGENTS.md's rule about queues that live in a
message).

- **Open the closing message with "Waiting on Aaron"**: "nothing", or one bullet per call with
  its Pick:, Evidence: and Risk:, in plain words (the Stop hook refuses a hash, a path or code
  there).
- **You cannot merge.** `gh pr merge` is blocked by the permission classifier. Name the PRs that are
  ready and stop; do not work around it.
- **Ask GitHub what is open at the moment you write it down, never your own memory of opening it.**
  These merge fast: rerun step 2's two commands immediately before writing the summary.
- **Anything you notice and do not do** becomes a `needs-triage` issue written for a reader with
  none of your context — not a line in the closing message. **At most ten per run**
  ([issue-tracker.md](../../../docs/agents/issue-tracker.md)'s Rules say what to do past ten).
- **A failing or flaky test is part of the work**, even when it is not yours and even when it is
  green on the rerun. Root-cause it; never widen a timeout to make it pass.
