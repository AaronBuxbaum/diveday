---
name: stacked-prs
description: "DiveDay's stack policy: related work stacks on the newest open layer; CI runs on top. Use when creating, publishing or landing a layer."
---

# Stacked pull requests

A stack is one linear chain of pull requests: the bottom targets `main`, each one above targets the
head branch of the one below. Aaron sets threads on varied work, comes back, and clicks **Merge** on
the top PR: GitHub merges every layer up to it, all or nothing. Registering and moving the chain is
`gh stack` (ADR [20261105-gh-stack-is-the-stack](../../../docs/architecture/decisions/20261105-gh-stack-is-the-stack.md)).

## The rule

**Stack only related work** (Aaron, 2026-12-19). Work that depends on an open layer, or shares a
file with the open stack, is cut from the newest open branch, any thread's: a dependent chain has
no other honest shape, and two branches that edit the same shared file (a `check:repo` row, a
baseline, a message bundle) conflict later, by hand. Work whose files are **disjoint** from the
open stack is cut from `main` (`git fetch origin main` first, every time), so one stuck layer never
holds it. To tell, run `node scripts/stack-map.mjs` in a checkout of the stack's top
(`git worktree add --detach <path> origin/<top>`): it lists each layer's own paths. Any overlap
with the files you will change, or doubt, means stack. A fix that must merge now also goes off
`main`. There is no maximum depth.

**CI runs on the top layer only** (ADR [20261105-ci-runs-on-the-top-of-the-stack](../../../docs/architecture/decisions/20261105-ci-runs-on-the-top-of-the-stack.md)):
the account has a fixed number of runners and Aaron merges the whole stack from the top, so
`stack-gate` in `ci.yml` skips every lower layer, and a slice of CI across layers never happens.
A lower layer's `CI result` passes titled **"Covered by #<top>"** over skipped jobs: untested here, its verdict is the top's. Label it `ci-now` and re-run (or push) to run CI there when the top is red and Aaron wants to merge up to it. A branch cut from `main` is in no stack, so `Top of the stack?` runs its CI in full. Fix a red top from the top; do not hold a
push for the layer below.

## Commands

Read stdin from `/dev/null`; `scripts/guard-bash.mjs` refuses the forms that open a prompt.

```sh
git fetch origin main
gh stack init <first-branch>                 # only when no stack is open; trunk defaults to main
gh stack add -Am "<message>" <branch> </dev/null   # a layer on top, never anywhere else
gh stack submit --auto </dev/null            # push, open draft PRs with the right bases, register the stack
gh stack link <pr> <pr> <pr>                 # adopt PRs that already exist; append by stack number
gh stack rebase                              # bring the layers forward, cascading from the bottom
gh stack push                                # force-with-lease; plain `git push` is refused after a rebase
```

- **Forks are impossible:** `gh stack add` refuses a non-top layer. A second thread starting from
  the same base goes on top instead.
- **A conflict** stops the rebase mid-way and names the files: `git add`, then
  `gh stack rebase --continue` (`--abort` backs out).
- **After merging a layer up** run **`pnpm regen`** and commit what it changed before you push.
- **`gh stack submit` leaves empty PR bodies.** Right after it, `gh pr edit` each body with its
  position line ([position.md](position.md)) and the repository's PR body rows.
- Merging is `gh stack merge <pr> --yes`, or the Merge button on the top PR. It checks only that
  each PR is open and not a draft; GitHub enforces protections. Merging is Aaron's.

## Reference

- [position.md](position.md) — finding your layer, the top and any other tip from git (`node scripts/stack-map.mjs`); the position line every PR body carries.
- [review.md](review.md) — a review comment on a stacked layer: answer it on the layer that owns the code.

## Claiming and closing

Claims follow the issue, not the stack: [docs/agents/issue-tracker.md](../../../docs/agents/issue-tracker.md)'s
"Claiming an issue" says which branch a claim names. Each layer's body lists `Closes #n`, one per
line under "## Follow-ups filed", for every issue whose claim names that layer's branch;
`scripts/check-pr-body.mjs` refuses the body without it.
