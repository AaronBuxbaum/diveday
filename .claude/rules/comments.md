---
paths:
  - "src/**"
  - "scripts/**"
  - "e2e/**"
---

# Code comments

A comment says a **why that still holds today**: the invariant the code protects, the case it
must not break, the reason a simpler version is wrong. The code says what; the commit and the PR
say when and who asked.

- **No history in a comment**: no issue or PR number, no date, no "review … item N", "task N",
  "loop", "pass" or "finding" citation, no person who asked, no account of what the code used to
  do. Point at a decision with its ADR id (`20261119-offline-roll-call-review`) or its H- id
  (`H-20260815-no-legacy`); those are allowed and say the same thing for longer.
- **Delete what the code or the commit already says**, and a comment that is no longer true.
  When you move or split a file, the comments do not come along unless they still earn it.
- **Short.** A paragraph on a module door or a safety invariant; a line or none on a helper.
- Enforced for `src` by `pnpm check:comment-history` (`scripts/check-comment-history.mjs`): the
  count of issue numbers, dates, review citations and names in each file's comments may only fall.
  Bank a fall with `--write`; the reasoning is [docs/agents/repo-checks/comment-history.md](../../docs/agents/repo-checks/comment-history.md).
