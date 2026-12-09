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
  move may carry existing comments along; delete the ones the code already says.
- **Not counted**: a tool directive with its reason (`biome-ignore`, `@ts-expect-error`), and one
  line citing the ADR id (`20261119-offline-roll-call-review`) or H- id (`H-20260815-no-legacy`)
  of a constraint code cannot express.
- **Guidance for the next agent goes in the lint rule or guard that fires when it goes wrong**,
  whose message names the fix.
- **A script under `scripts/`** opens with the sentence it holds and stays short; no history (issue
  number, date, person, what the code used to do) anywhere.
