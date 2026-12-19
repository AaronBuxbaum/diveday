# The scripts rules

For `scripts/`, `.claude/` and `.github/`; the rules themselves are in `.claude/rules/scripts.md`.

- **Every subprocess is bounded.** A synchronous `spawnSync`/`execFileSync` in `scripts/` goes
  through `runBounded`/`readBounded` in `scripts/subprocess.mjs`, with a ceiling from
  `SUBPROCESS_TIMEOUTS` — an unbounded one is how `pnpm check` hung permanently on a cloud runner
  (2026-08-14). Argument arrays, never a shell string, when any argument comes from a payload.
- **A hook fails open.** Every script wired in `.claude/settings.json` exits 0 on an unparseable
  payload, a missing binary, a timeout, or its own bug: a hook that blocks a session because it
  broke is worse than the thing it prevents. A `Stop` hook honours `stop_hook_active` so it cannot
  loop a session against itself. A refusal names the correct form, because a guard that only says
  no gets routed around. The full roster and each hook's reasoning:
  [docs/agents/session-hooks.md](../session-hooks.md). Hooks load at session start,
  so a change to one needs a restart to take effect.
- **A guard gets a test beside it.** `scripts/check-<name>.mjs` ships with
  `scripts/check-<name>.test.mjs`, and a hook with `scripts/<name>.test.mjs`; `pnpm agent:health`
  lists the ones without. The "leaves alone" cases carry at least as much weight as the refusals.
- **A guard is spawned by `scripts/check-repo.mjs`** or it never runs; `pnpm check:agents` fails on
  one that is not in the table, and on any of `AGENTS.md`, `docs/agents/working-rules.md` or this
  file's opening line naming a different count than the table holds (`scripts/agent-layer.mjs`).
- **Ratchets turn one way.** `--write` banks a fall and refuses a rise; `--absorb "<why>"` records a
  deliberate rise with its reason in the baseline diff. `copy` (its domain half), `architecture`, `voice`, `bundle-reach`, `route-coverage` and
  `context-budget` all work this way. Every count but `route-coverage`'s lives in
  `scripts/ratchets.json`, one section per counter, read and banked through `scripts/ratchet.mjs`;
  `route-coverage.json` and `image-sizes.json` stay their own files because they are data a guard
  checks against, not counters that only fall. `locale` is a flat gate: an es-ES value
  identical to the English fails unless it is exactly a name in `src/i18n/proper-names.ts` or `DELIBERATELY_IDENTICAL` names its key with a reason
  ([docs/agents/repo-checks.md](../repo-checks.md)).
- **The agent layer is checked** (`scripts/check-agents.mjs`): every skill has frontmatter whose
  `name` matches its directory and a `description` (the only part every session pays for), a skill
  linked in from `.agents/skills/` included; every local skill is in `.claude/skills/README.md` and
  mentioned in `AGENTS.md`, and every linked one has a `skills-lock.json` entry and keeps the local
  lines a sync would undo (`VENDORED_SKILL_OVERRIDES`); every reviewer agent is in the index, and only its frontmatter names its model or effort (`restatedAgentPins`), and its body asks for a **Dropped** list; no route-map row sits in both `AGENTS.md` and `route-map.md`; every backticked repo path in `AGENTS.md` and in
  `.claude/rules/*.md` exists, and in the handoff docs (`docs/agents/*.md`, the local skills'
  `SKILL.md`, `.claude/agents/*.md`) too, except on a line telling history ("(was …)", "until
  2026-…") or naming a gitignored output — ten live instructions there pointed at moved files on
  2026-10-13; every file a feature area's or concept folder's `README.md` names exists too, a bare name
  (`registry.ts`) read against its folder and anything outside it written as a repo path (issue #2755); every allowlist entry and every hook command in
  `.claude/settings.json` names a real script or package script; nothing in `.mcp.json` launches
  through a package manager.
- **Always-loaded context is budgeted** (`scripts/check-context-budget.mjs`): `AGENTS.md`,
  `CLAUDE.md`, any `.claude/rules/*.md` **without** `paths:` frontmatter, and every skill's and
  agent's `description:` line. A path-scoped rule is paid for only by the session that reads a
  matching file, which is why a rule that only matters under one directory goes in `.claude/rules/`
  with `paths:` and never in `AGENTS.md`. The fix for a red budget is to move the long half into
  `docs/` or a scoped rule and leave a pointer — never to compress the prose.
- **CI** (`.github/workflows/ci.yml`) shards the unit suite four ways and runs the whole e2e and
  visual suites; a local session runs the focused forms only. `scripts/check-ci-change-detection.mjs`
  pins how CI decides what to run — read
  [docs/agents/repo-checks.md](../repo-checks.md) before touching it. Only the top layer
  of a stack runs the gate (ADR 20261105-ci-runs-on-the-top-of-the-stack).
- **Skills** state *how*, docs state *what and why*; a skill that contradicts an ADR or the code is
  stale and is fixed in the same change. Keep a `description:` specific about its trigger, then
  short — the body is where length belongs. A reviewer agent lists only the tools it needs.
- **Text a human will copy is written unwrapped** — one line per paragraph — in a script's output as
  in a doc.
