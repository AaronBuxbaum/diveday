---
paths:
  - "src/**"
  - "scripts/**"
  - "e2e/**"
---

# Code comments

Say it in code: a name, an extracted function or constant, a type. A comment that explains a
surprise in our own code marks code to reshape, and a comment that justifies a workaround teaches
the next agent to copy it.

- **A change adds no comment lines under `src`, `e2e` or `scripts`** (`pnpm check:repo comments`). A split or a
  move may carry existing comments along; delete the ones the code already says.
- **Not counted**: a tool directive with its reason (`biome-ignore`, `@ts-expect-error`,
  `mutation-ok: <why>`), the one-line sentence a guard's header opens with, and one line citing the id of an ADR (`20261119-offline-roll-call-review`) or
  H- decision (`H-20260815-no-legacy`) that exists, for a constraint code cannot express (held: comments).
- **A change adds no excuse from a rule, whichever tool reads it** (`pnpm check:repo excuses`): no `<tag>-ok`,
  `biome-ignore`, `@ts-ignore` or `diveday:allow-*`. Hard is not a reason. Do what the rule asks, or use
  the name the rule reads (`unshownOrder`, `byPlace`, `placeholders`). Where it truly cannot be done, Aaron decides, and the line names that H- id.
- **Guidance for the next agent goes in the lint rule or guard that fires when it goes wrong**,
  whose message names the fix.
- **No history in a comment**, under `scripts/` too: no issue or PR number, date, review citation
  or person (`pnpm check:repo comments` refuses a rise in a changed file), and no account of what the
  code used to do. A script opens with the sentence it holds and stays short.
