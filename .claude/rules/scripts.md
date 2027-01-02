---
paths:
  - "scripts/**"
  - ".claude/**"
  - ".github/**"
---

# Rules for `scripts/`, `.claude/` and `.github/`

The `pnpm check:repo` guards, the session hooks, the skills and reviewer agents, and CI. `node scripts/rule-tables.mjs scripts` prints what a machine holds.

- **Every subprocess is bounded**: `runBounded`/`readBounded` in `scripts/subprocess.mjs` with a
  ceiling from `SUBPROCESS_TIMEOUTS`; argument arrays, never a shell string built from a payload
  (an unbounded call hung `pnpm check` on 2026-08-14). Biome's `noRestrictedImports` refuses
  `node:child_process` in `scripts/` outside the wrappers and the two long-lived servers.
- **Every script is type-checked** (`pnpm typecheck:scripts`, part of `pnpm typecheck`): state an
  option's or an empty list's type in JSDoc with no prose after it, which `check:repo comments`
  does not count.
- **A hook fails open** on a bad payload, a missing binary, a timeout or its own bug; a `Stop` hook
  honours `stop_hook_active`; a refusal names the correct form. Hooks load at session start. Roster
  and reasoning: [docs/agents/session-hooks.md](../../docs/agents/session-hooks.md).
- **A guard gets a test beside it** (`scripts/check-<name>.test.mjs`, `scripts/<name>.test.mjs` for
  a hook), "leaves alone" cases included; `pnpm agent:health` lists the ones without.
- **A guard registers itself**: its header ends `@guard <id>` and `@rule <file>` (a `.grit` rule
  takes `@rule` alone), `pnpm check:repo` spawns every one, and a `check-*.mjs` that is not a guard
  says `@guard-off <why>`. A rule test is found by the Vitest `guards` project. The holder opens
  with the sentence it holds; `pnpm check:repo agents` refuses one with no sentence, no rule file
  or a cited ADR that does not exist. State no counts.
- **A limit is a rule, never a stored count**: a number in a shared file conflicts on every branch and
  only asks for "no worse". Refuse the breach, on changed lines if the old ones cannot all go at once.
- `locale` refuses any es-ES value identical to the English; name a deliberate one in
  `DELIBERATELY_IDENTICAL`; a brand, acronym, course or place name goes in `src/i18n/proper-names.ts`.
- **The agent layer is checked** by `scripts/check-agents.mjs`: skill frontmatter, the hooks table,
  every backticked path in `AGENTS.md`, these rules, `docs/agents/`, the local skills, the
  reviewer agents and each feature area and concept `README.md`, hook and allowlist commands, and
  `.mcp.json` launches.
- **Always-loaded context is budgeted** by `scripts/check-context-budget.mjs` (`AGENTS.md`,
  `CLAUDE.md`, unscoped rules, model-visible skill and agent descriptions), and a `docs/agents/` page
  may hold at most 300 lines. The fix for red is to move the long half into `docs/` or a scoped
  rule, or split the page, and leave a pointer. A guard's write-up is its own
  `docs/agents/repo-checks/<guard>.md`, which `check:repo` prints when the guard fails.
- **CI** (`.github/workflows/ci.yml`) runs the whole suites; read the CI-change-detection write-up
  before touching `scripts/check-ci-change-detection.mjs`. Only the top stack layer runs the gate
  (ADR 20261105-ci-runs-on-the-top-of-the-stack).
- **Skills state how, docs state what and why**; a skill that contradicts an ADR or the code is
  fixed in the same change. A reviewer agent lists only the tools it needs.
- **A rule you loosen, you say so**: a deleted or weakened test, a changed expected answer or an edited check needs `## Rules changed` and a `referee-reviewer` line in the PR body (`scripts/check-referee-edits.mjs`).
