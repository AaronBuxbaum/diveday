# comments

`scripts/check-comments.mjs` diffs the branch against its merge base with the trunk and counts comment lines in each changed file under `src`, `e2e` and `scripts` (`src/content` and the tests under `scripts` left out). A file's count may not rise, and neither may the total across the diff: a split or a move carries its comments along, and nothing new is written. Nothing is banked, so there is no baseline to update.

Comments were 23% of `src`. Every agent that opens a file pays to read them, and a comment that justifies a workaround makes the pattern look intended, so the next agent copies it.

Not counted: a tool directive (`biome-ignore`, `@ts-expect-error`, `@vitest-environment`, a `<tag>-ok` in a file that tag's guard reads), in `scripts/`, a JSDoc type with no prose after it (`@param {string} file`), which is how a `.mjs` script states a type the checker reads, the one-line sentence a guard's header opens with, and a line citing the id of an ADR (`20261119-offline-roll-call-review`) or H- decision whose file exists under `docs/architecture/decisions` or `docs/product/human-decisions`.

The same diff holds history: the issue and PR numbers, ISO dates, review citations and names inside the comments of a changed file under `src`, `e2e` or `scripts` may not rise. The commit and the pull request carry who, when and which issue.

A new excuse from a rule is refused by [excuses](excuses.md). An exemption a rule should know about is a name the rule reads: `unshownOrder` (`src/db/platform/query-helpers.ts`) for an order nobody is shown, `byPlace` and `placeholders` (`src/components/ui/by-place.tsx`) for rows whose place is their only identity.

The fix for red is to say it in code (rename, extract a named function or constant, let a type carry it), and to put guidance an agent needs into the lint rule or guard that fires on the mistake. Comments are found line by line, not parsed: a quote opens a string unless a letter or digit stands before it (so an apostrophe in JSX text does not), and a `//` or `/*` inside a string, a template literal across lines included, is not read as a comment.
