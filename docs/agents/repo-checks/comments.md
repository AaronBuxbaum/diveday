# comments

`scripts/check-comments.mjs` diffs the branch against its merge base with the trunk and counts comment lines in each changed file under `src` and `e2e` (`src/content` left out). A file's count may not rise, and neither may the total across the diff: a split or a move carries its comments along, and nothing new is written. Nothing is banked, so there is no baseline to update.

Comments were 23% of `src`. Every agent that opens a file pays to read them, and a comment that justifies a workaround makes the pattern look intended, so the next agent copies it.

Not counted: a tool directive (`biome-ignore`, `@ts-expect-error`, `@vitest-environment`), and a line citing an ADR id (`20261119-offline-roll-call-review`) or an H- decision id.

The fix for red is to say it in code (rename, extract a named function or constant, let a type carry it), and to put guidance an agent needs into the lint rule or guard that fires on the mistake. Comments are found line by line, not parsed, so a `//` inside a string after a space is read as a comment on both sides of the diff alike.
