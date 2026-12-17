# comment-total

`scripts/check-comment-total.mjs` adds up the counted comment lines under each folder of `src` and under `e2e`, with the same reader and the same exceptions as [comments](comments.md), and refuses a folder above its number in `scripts/ratchets.json`. `comments` compares a branch with its merge base, so it cannot see a rise that arrives by a merge of an older branch; this total can.

A fall is not refused. Bank it with `node scripts/check-comment-total.mjs --write` when a change thins a folder, so the ceiling follows the backlog down.
