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

- **A change adds no comment lines under `src` or `e2e`** (`pnpm check:comments`). A split or a
  move may carry existing comments along; delete the ones the code already says. Each folder's
  total may only fall (`pnpm check:comment-total`; `--write` banks a fall).
- **Not counted**: a tool directive with its reason (`biome-ignore`, `@ts-expect-error`,
  `mutation-ok: <why>`), and one line citing the id of an ADR (`20261119-offline-roll-call-review`) or
  H- decision (`H-20260815-no-legacy`) that exists, for a constraint code cannot express (held: comments).
- **A change adds no `biome-ignore` line** (`pnpm check:comments`): do what the rule asks, or use
  the name the rule reads (`unshownOrder`, `byPlace`, `placeholders`).
- **Guidance for the next agent goes in the lint rule or guard that fires when it goes wrong**,
  whose message names the fix.
- **No history in a comment**, under `scripts/` too: no issue or PR number, date, review citation
  or person (`pnpm check:comments` refuses a rise in a changed file), and no account of what the
  code used to do. A script opens with the sentence it holds and stays short.
