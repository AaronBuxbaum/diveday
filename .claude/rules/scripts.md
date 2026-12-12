---
paths:
  - "scripts/**"
  - ".claude/**"
  - ".github/**"
---

# Rules for `scripts/`, `.claude/` and `.github/`

The `pnpm check:repo` guards, the session hooks, the skills and reviewer agents, and CI. [What a machine holds](../../docs/agents/repo-checks/held-by-a-machine.md#scripts) is generated; the reasoning and incidents are in
[docs/agents/repo-checks/rules-scripts.md](../../docs/agents/repo-checks/rules-scripts.md).

- **Every subprocess is bounded**: `runBounded`/`readBounded` in `scripts/subprocess.mjs` with a
  ceiling from `SUBPROCESS_TIMEOUTS`; argument arrays, never a shell string built from a payload
  (an unbounded call hung `pnpm check` on 2026-08-14). Biome's `noRestrictedImports` refuses
  `node:child_process` in `scripts/` outside the wrappers and the two long-lived servers.
- **A hook fails open** on a bad payload, a missing binary, a timeout or its own bug; a `Stop` hook
  honours `stop_hook_active`; a refusal names the correct form. Hooks load at session start. Roster
  and reasoning: [docs/agents/session-hooks.md](../../docs/agents/session-hooks.md).
- **A guard gets a test beside it** (`scripts/check-<name>.test.mjs`, `scripts/<name>.test.mjs` for
  a hook), "leaves alone" cases included; `pnpm agent:health` lists the ones without.
- **A rule is one row in `scripts/rules-registry.mjs`**: a guard is a line in its `GUARDS` table,
  which `pnpm check:repo` spawns, and a rule test is found by the Vitest `guards` project. Each
  guard and GritQL rule is in `RULE_FILES`, which renders [held-by-a-machine.md](../../docs/agents/repo-checks/held-by-a-machine.md). Its
  holder opens with the sentence it holds; `pnpm check:agents` refuses a guard missing from
  `GUARDS`, a holder with no header sentence, or a cited ADR that does not exist. State no counts.
- **Ratchets turn one way**: `--write` banks a fall, `--absorb "<why>"` records a rise with its
  reason. `locale` refuses any es-ES value identical to the English; name a deliberate one in
  `DELIBERATELY_IDENTICAL`.
- **The agent layer is checked** by `scripts/check-agents.mjs`: skill frontmatter, the skill index,
  every backticked path in `AGENTS.md`, these rules, `docs/agents/`, the local skills, the
  reviewer agents and each feature area and concept `README.md`, hook and allowlist commands, and
  `.mcp.json` launches.
- **Always-loaded context is budgeted** by `scripts/check-context-budget.mjs` (`AGENTS.md`,
  `CLAUDE.md`, unscoped rules, model-visible skill and agent descriptions), and a `docs/agents/` page
  may hold at most 300 lines. The fix for red is to move the long half into `docs/` or a scoped
  rule, or split the page, and leave a pointer. A guard's write-up is its own
  `docs/agents/repo-checks/<guard>.md`, which `check:repo` prints when the guard fails.
- **A skill linked in from `.agents/skills/`** has its source there and an entry in
  `skills-lock.json`; adding or removing one touches all three.
- **CI** (`.github/workflows/ci.yml`) runs the whole suites; read the CI-change-detection write-up
  before touching `scripts/check-ci-change-detection.mjs`. Only the top stack layer runs the gate
  (ADR 20261105-ci-runs-on-the-top-of-the-stack).
- **Skills state how, docs state what and why**; a skill that contradicts an ADR or the code is
  fixed in the same change. A reviewer agent lists only the tools it needs.
- **A rule you loosen, you say so**: a deleted or weakened test, a changed expected answer, a lowered floor, a raised ratchet or an edited check needs `## Rules changed` and a `referee-reviewer` line in the PR body (`scripts/check-referee-edits.mjs`).
- **Text a human will copy is written unwrapped**, in a script's output as in a doc.
