# Evaluations

`assists/` grades the product's reply drafts ([its README](assists/README.md)). The rest of this
page is the agent setup's.

## Agent setup evaluations

[The runner](../scripts/agent-evals.mjs) scores whether a change to the agent instructions makes
sessions do the work better. Each task in `agents/tasks.json` pins a commit before a real fix, a
prompt a person would type, and probes [graded by script](../scripts/agent-eval-score.mjs): the
fix's own test passes on the session's tree, the session's own test fails without its change and
passes with it, no forbidden path changed, no guard refused, every reviewer the changed paths owe was launched. Where the fix's own
test asks for a name the prompt never gives, `agents/hidden/` holds one that asks only for the
behavior. The score is the probe pass rate over tasks and k trials with a 95% bootstrap interval; a change is read against it.

```sh
node scripts/agent-evals.mjs --validate
node scripts/agent-evals.mjs --recorded evals/agents/recordings
node scripts/agent-evals.mjs --run base=origin/main head=HEAD --runs 3 --model sonnet
```

The first two cost nothing and run in CI. The third is the real measurement: one signed-in
headless session per task, arm and trial, each in a throwaway worktree at the task's commit
carrying that arm's instructions, with `evals/` removed so the session never sees a probe.
Where `claude -p` cannot sign in (a cloud container), the caller supplies the sessions:

```sh
node scripts/agent-evals.mjs --prepare base=origin/main --runs 2 --task <id,id> --out <dir>
node scripts/agent-evals.mjs --measure <dir>/<name>.trial.json
node scripts/agent-evals.mjs --recorded <dir>
```

Prepare prints each trial's file, worktree and prompt; give a fresh subagent the worktree and the
prompt and nothing about the test. A subagent loads the path-scoped rules of the main checkout, so
check out the arm's commit there while its sessions run. A trial with no transcript is graded on its
tree alone.

`aa=<ref>` and `knockout=<ref>` arms calibrate it: a blank line added to `AGENTS.md` must score
within noise, a line the guards refuse must score lower, outside it. If either fails, fix the
tasks, not the thresholds. `.github/workflows/agent-evals.yml` grades recordings on a pull request
that changes the instructions, runs base against head on dispatch (and comments the score change),
and calibrates against main monthly.

`agents/recordings/` holds synthetic trials that exercise the grading and calibration; they
measure no instructions. Commit a real recording set only with its model, turn cap and run count.
