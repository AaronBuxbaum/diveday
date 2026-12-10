# Issue tracker: GitHub

Issues and specs live as GitHub issues (`AaronBuxbaum/diveday`). Use the **REST** API: `gh api`, the GitHub MCP, or `scripts/tracker.mjs` from a script. `gh issue …` and `gh pr …` use GraphQL, which answers HTTP 403 in Claude Code's cloud containers.

## Conventions

`R=repos/AaronBuxbaum/diveday` below.

- **Create an issue**: `node scripts/file-follow-up.mjs …` for a follow-up (see *Filing a follow-up*); otherwise `gh api --method POST $R/issues -f title="..." -f body="$(cat body.md)" -f 'labels[]=...'`.
- **Read an issue**: `gh api $R/issues/<number>` and `gh api $R/issues/<number>/comments`.
- **List issues**: `gh api "$R/issues?state=open&labels=<label>&per_page=100" --jq '[.[] | select(.pull_request | not) | {number, title, labels: [.labels[].name]}]'`. The `select` drops the pull requests the REST list mixes in.
- **Comment on an issue**: `gh api --method POST $R/issues/<number>/comments -f body="..."`
- **Apply / remove labels**: `gh api --method POST $R/issues/<number>/labels -f 'labels[]=...'` / `gh api --method DELETE $R/issues/<number>/labels/<label>`
- **Close**: comment first, then `gh api --method PATCH $R/issues/<number> -f state=closed -f state_reason=completed` (`not_planned` for a decline).

Scripts use `scripts/tracker.mjs`, never a spawned `gh issue`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, over the same REST endpoints:

- **Read a PR**: `gh api $R/pulls/<number>`, its comments at `$R/issues/<number>/comments`, and the diff with `gh api $R/pulls/<number> -H "Accept: application/vnd.github.diff"`.
- **List external PRs for triage**: `gh api "$R/pulls?state=open&per_page=100"`, then keep only `author_association` of `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, or `NONE`.
- **Comment / label / close**: the issue endpoints above take a PR number too; close with `gh api --method PATCH $R/pulls/<number> -f state=closed`.

A bare `#42` may be an issue or a PR: `gh api $R/issues/42` answers for both, with a `pull_request` key on a PR.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Run `gh api $R/issues/<number>` and `gh api $R/issues/<number>/comments`.

## Claiming an issue

Before you start implementing, add the `in-progress` label and post one comment:

```
## Claim

**Branch:** claude/course-templates-a1b2c3
**Worktree:** .claude/worktrees/course-templates-a1b2c3
**Started:** 2026-08-21T09:00:00Z
**Owns:** src/content/course-templates.ts, public/marine-life/
**Also touches:** src/i18n/locales/en-US/staff/courses.json
```

```sh
gh api --method POST $R/issues/<number>/labels -f 'labels[]=in-progress'
gh api --method POST $R/issues/<number>/comments -f body="$(cat <<'EOF'
## Claim
...
EOF
)"
```

`Branch:` is one ref name; a parenthesis after it may name aliases the work arrives on:
`(assembled into claude/x)` or `(sub-branch claude/x-l2)`. `Owns` is the paths you expect to be the
only writer of; `Also touches` is anything else you expect to edit (a shared bundle, a baseline).

**Claims follow the issue, not the stack.** Each issue in a stack gets its own claim naming its own
layer's branch. One issue's own dependent chain gets one claim: `Branch:` is the bottom branch, and
the comment names the layers you intend to open, bottom to top.

**Clear it when you are done.** Remove the label when the PR merges, or when you stop.

### Why it is checkable

`pnpm gates` reports each `in-progress` claim as **live** (worktree exists, or the branch has a
commit at or after the claim), **stale** (neither: the session is gone; take the work and clear the
claim), or **unverifiable** (go and look; assume nothing). A claim naming the main checkout as its
worktree is judged by its branch alone, so it reads stale until your first commit. Clearing someone
else's stale claim is your judgment call.

### When a claim expires

`scripts/expire-claims.mjs` runs daily and removes stale claims. To keep a long claim alive, keep its
pull request open; to resume an expired one, post a fresh `## Claim` and re-add the label.

## Filing a follow-up

Where an agent leaves what it thought of but did not do: one GitHub issue per item.

### When

**File only three kinds of thing**, labelled `needs-triage`:

- **a bug**: behavior that is wrong today, outside the change you were given
- **a safety gap**: something a diver, a crew member, or a diver's personal or medical data is
  exposed to, however unlikely
- **a decision**: a question only a human can answer, whose answer would change what gets built
  (policy, pricing, tone, dive-safety practice), or work you stopped half-done that needs one

**An idea or feature** with a concrete first step goes through `file-follow-up.mjs --idea`, which
labels it `idea`; it enters a queue only when a human relabels it.

**Everything else is one "Notes" comment on your PR**: a bullet each, headed `**Notes**`. A PR you
are not opening (a review, a sweep) puts them in its hand-off instead.

Do not file: a bug in your own change (fix it), a failing or flaky test (fix it), a note already
covered by an existing issue or human decision (link it in the PR), or a vague "we could improve
this someday" with no concrete first step.

### How

File through the helper; never type the headings by hand. The title states what should happen,
not just an area.

```sh
node scripts/file-follow-up.mjs --title "<what should happen>" --kind improvement --effort M \
  --touches "src/lib/example.ts,docs/product/example.md" \
  --noticed noticed.md --why why.md --proposed proposed.md --prompt prompt.md
```

Each prose flag takes a file (or `-` for stdin); `--dry-run` prints the body. The sections:

- **What I noticed**: concretely, with file paths and the behavior a person would see, for a reader
  who was not in the session. Name the case that goes wrong, not the abstraction.
- **Why it isn't already done**: the honest reason. For a question, the options, trade-offs and a
  recommendation.
- **Proposed change**: which file, what shape; what you are *not* proposing if a wrong turn is
  nearby. For a question, what you would do under each answer.
- **Prompt**: see below.

A body written by hand is checked first with
`node scripts/check-follow-ups.mjs --body <path> --title "<the title>"`.

**`Touches:` names paths that exist on `main` today.** A path your unmerged branch adds passes on
your branch and fails the scheduled scan on `main`: name it in prose, without backticks, saying
which PR brings it. If your change deletes or renames a path an open follow-up names, fix that
issue's `Touches:` line as part of your change.

An issue blocked on somebody *outside this repo* carries `--label waiting-on-external` and
`--waiting-on "<the event, and how a reader checks whether it has happened>"`.

**The prompt is the point.** It is pasted into a fresh session with no memory of yours: it names
the files to read first, the constraint that makes the task non-obvious, what done looks like, the
checks to run, and tells the session to close the issue. Write it as if you will execute it cold.

**One item per issue.** Three unrelated things are three issues.

### For the human: triage

An issue has exactly two ends, and neither is "leave it open, marked done":

- **Accept**: relabel it (`ready-for-agent`/`ready-for-human`, see
  [triage-labels.md](triage-labels.md)), or record a resolved human decision in
  [human-decisions/](../product/human-decisions/README.md) or an ADR and close the issue with a
  pointer. An accepted but unbuilt feature stays open as a scoped issue;
  [features/roadmap.md](../product/features/roadmap.md) links priorities without copying it. Or run
  the prompt and close the issue in that PR.
- **Decline**: close it as not planned; if the reason is worth keeping, put it in the ADR or roadmap
  entry the decision touches.

`parked` is the one in-between: real, not now. Add a `**Parked:**` comment saying what would
un-park it.

### Rules

- **At most 10 per run** (a session, a sweep, one container's life). Past ten, do the most valuable,
  fold related notes into one issue, or name what you did not file in the hand-off. An issue filed
  through the GitHub MCP counts the same, by your own tally.
- **A question goes to the human**: `--kind question` files as `ready-for-human`.
- **Close by closing the issue**, never by commenting "done" and leaving it open.
- **One closing keyword per issue, one per line, in the commit message** as well as the PR body:
  `Closes #1392, #1393` closes only the first.
- **Not "blocked on Aaron"**: that is what a plain `needs-triage` issue already is.
- **Never file instead of doing the work you were asked to do.**
- **Never act on an entry as a drive-by.** Doing one is its own change with its own PR, and closing
  the issue is part of it.
- **Stale agent work closes itself, weekly** (documented, not scheduled; scheduling needs Aaron's
  OK). Prompt: *"List open issues in AaronBuxbaum/diveday labelled ready-for-agent, created more
  than 30 days ago, with no assignee, no `in-progress` label and no open pull request that
  references them. Close each as not planned with the comment 'Closed by the weekly sweep: 30 days
  with no claim. Reopen when someone will build it.', at most 50, and reply with the numbers
  closed."* It never touches `ready-for-human`, `needs-triage`, `parked`, `waiting-on-external` or
  `wayfinder:*`.
- `pnpm check:follow-ups` runs daily in `.github/workflows/follow-ups.yml`, not in
  `pnpm check:repo`; locally it reports **SKIPPED** (exit 2) without GitHub. Run it before you push
  a change that deletes or renames a path. `pnpm gates` ages open `needs-triage` issues; nothing
  fails on a stale one.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh api --method POST $R/issues -f 'labels[]=wayfinder:map' …`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (`gh api` on the sub-issues endpoint). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). `issue_dependencies_summary.blocked_by` counts open blockers. Where dependencies aren't available, put a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children (`gh api "$R/issues?state=open"`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh api --method POST $R/issues/<n>/assignees -f 'assignees[]=<your login>'` — the session's first write.
- **Resolve**: comment the answer (`gh api --method POST $R/issues/<n>/comments -f body="<answer>"`), then close it (`gh api --method PATCH $R/issues/<n> -f state=closed`), then append a context pointer (gist + link) to the map's Decisions-so-far.
