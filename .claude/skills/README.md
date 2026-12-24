# DiveDay skill library

Task-scoped playbooks for the AI sessions that build this project — concrete file paths, exact
commands, known pitfalls — so a session executes recurring workflows correctly without
re-deriving them from the full doc set.

Skills complement, never override, `AGENTS.md` and `docs/`. If a skill contradicts an ADR or the
code, the ADR/code wins — fix the skill in the same commit; skills are documentation and fall
under the same sync duties (docs/README.md).

`AGENTS.md` is loaded by every session in full; a **rule** in `.claude/rules/<area>.md` loads when
a session reads a file its `paths:` match; a **skill** loads when invoked, but its `description:`
is in every session's listing; the **hooks** are in
[docs/agents/session-hooks.md](../../docs/agents/session-hooks.md).

## Index

Each skill's `description:` line is its index entry: the host lists it, and it says when the skill
applies and which sibling takes the neighbouring request. Read them all with
`grep -H '^description:' .agents/skills/*/SKILL.md`. A skill with `disable-model-invocation: true`
runs only when a person types its name.

Reviewer agents (`.claude/agents/`): `design-critic` (delight principles), `dive-domain-expert`
(dive-industry correctness — required for safety-critical surfaces), `security-reviewer` (tenant
isolation, authz, data exposure — required for auth/allowlist/token/PII/export changes),
`conversion-reviewer` (persuasion/conversion quality on marketing pages and private sales
collateral — recommended after drafting or editing a marketing page, switching guide, or
`commercial-outreach` artifact), `referee-reviewer` (reads only a pull request's edits to tests,
floors, ratchets and checks — required when `## Rules changed` is not "none"). Each agent's
frontmatter pins its model and effort. The three required reviewers report in the shape of
[review-rubric.md](../../docs/agents/review-rubric.md), saved as the receipt a "launched" line
needs; a safety-critical surface gets one run
([working-rules.md](../../docs/agents/working-rules.md#hard-rules)). `Explore` is not a reviewer:
it replaces the built-in scout with a read-only one. `poteto-agent` and
`comment-sicko` came with pstack and run only inside its skills
([pstack.md](../../docs/agents/pstack.md)).

## Canonical source

All skill bodies live in `.agents/skills/`; Claude directories are symlinks. Local skills have
`sourceType: local` in `skills-lock.json`; only upstream entries are vendor-managed.

## Maintenance

- A skill states *how* to do a recurring task; a doc under `docs/` states *what the product is
  and why*. Don't move product truth into skills — link to it.
- When a workflow changes (new CI job, renamed script, new harness), update the affected skill in
  the same commit.
- Keep frontmatter `description` fields specific about triggers — they are how sessions decide to
  load the skill. They are also the only part of a skill that **every** session pays for, whether or
  not it opens the file, which is why `pnpm check:repo context-budget` counts them alongside AGENTS.md
  and refuses a silent rise. Specific about the trigger, then short; the body is where the length
  belongs, because the body is loaded on purpose.
- Keep each local `SKILL.md` under about 6k characters: the steps, and one pointer line per
  supporting file in the same folder saying when to read it. Reference (incidents, tables, full
  command walkthroughs) lives in those files. An invoked skill stays in context for the rest of the
  thread, so its length is paid on every later call (H-20261014-agents-md-size).
- An upstream skill (`sourceType: github` in `skills-lock.json`) is pinned, and a
  sync overwrites it. The few lines changed locally are listed in `VENDORED_SKILL_OVERRIDES`
  (`scripts/agent-layer.mjs`) with the wording that replaced them; after a sync, `pnpm check:repo agents`
  names each one the sync brought back, and the fix is to re-apply that wording.
- `pnpm check:repo agents` (part of `check:repo`/`check`) fails on drift and names the fix.
