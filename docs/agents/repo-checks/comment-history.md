# comment-history

`scripts/check-comment-history.mjs` counts the history inside each `src` file's comments: issue and PR numbers (`#1234`, `issue 1234`), ISO dates, review citations (`review … item 13`, `audit finding 4`, `loop 5, row 10`, `task 21`) and the name of the person who asked. A comment that narrates how the code got here is read by every agent that opens the file after it, a split carries it along, and it goes stale while the code moves on; the commit and the PR already hold when and who. The rule is `.claude/rules/comments.md`.

Counts are banked per file in the `comment-history` section of `scripts/ratchets.json`: a file not in the baseline may have none, a banked count may only fall, and a fall is banked in the same change with `--write`. `--absorb "<why>"` records a rise, which only a merge or a wider pattern should cause. `--report` prints the files with the most markers.

H- decision ids and ADR ids (`20261119-offline-roll-call-review`) are the allowed way to point at a decision and are not counted: they write their date without dashes. Comments are found line by line, not parsed, so a `//` inside a string after a space can over-count a line; nothing it misses is ever refused.

The fix for red is to say the reason that still holds, or link the ADR or H- decision, and delete the rest.
