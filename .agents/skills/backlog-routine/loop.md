# Backlog routine: the commands and edge cases behind the loop

Part of the **backlog-routine** skill ([SKILL.md](SKILL.md)), whose numbered steps these follow. A
step with nothing to add is not listed.

## 2. Read what GitHub says about your open pull requests

```sh
R=repos/AaronBuxbaum/diveday
gh api "$R/pulls?state=open&per_page=100" --jq '[.[] | select(.user.login == "<your login>") | {number, title, sha: .head.sha}]'
gh api "$R/commits/<sha>/check-runs" --jq '.check_runs[] | {name, conclusion}'
gh api $R/issues/<n>/comments    # the conversation
gh api $R/pulls/<n>/comments     # the inline review threads
```

- **A red check** is fixed on the branch that owns the defect, which in a stack is often not the layer
  the failure was reported on (*When a lower layer goes red* in [stack.md](stack.md)). A `reg` failure
  is the visual report: read every diff image and explain each one in the pull request
  ([visual-triage](../visual-triage/SKILL.md)).
- **A review bot does not know this repository's rules** and will propose changes `pnpm check:repo`
  refuses: check before acting. Nobody else comes back for a thread you never read.
- **An open `automation/durations-refresh` pull request** was opened with the workflow token, which
  starts no CI: check it out, `git commit --allow-empty -m "Run CI on the durations refresh"`, push.
  Its diff is two JSON files of recorded shard durations. Once green, name it as ready.

## 3. Pick

`gh api "repos/AaronBuxbaum/diveday/issues?labels=ready-for-agent&state=open&per_page=100"`

## 4. Refuse the ones that are not yours

A *Blocked by* section naming a human decision is easy to miss: read the whole body before claiming.

## 5. Claim

A stack here spans several unrelated tickets, so each carries its own claim naming its own layer; one
claim covering several layers is only for a chain built for a single issue
([issue-tracker.md](../../../docs/agents/issue-tracker.md)).

## 6. Check the premise before building it

Roughly half of these tickets describe something no longer true, or true for a different reason.
Render the page, read the *compiled* CSS, run the query, count the call sites. When the premise does
not survive, say so in the PR **and** the issue, and log the decision.

## 9. Finish, and go back to step 1

Do not wait for the pull request you just opened to merge: it is the human's to merge, and the next
ticket does not depend on it.
