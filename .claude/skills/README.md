# DiveDay skill library

Task-scoped playbooks for the AI sessions that build this project — concrete file paths, exact
commands, known pitfalls — so a session executes recurring workflows correctly without
re-deriving them from the full doc set.

Skills complement, never override, `AGENTS.md` and `docs/`. If a skill contradicts an ADR or the
code, the ADR/code wins — fix the skill in the same commit; skills are documentation and fall
under the same sync duties (docs/README.md).

Three mechanisms, three costs. `AGENTS.md` is loaded by every session in full. A **rule** in
`.claude/rules/<area>.md` carries `paths:` frontmatter and loads only when a session reads a
matching file — the rules and the route-map detail for one area live there, not in `AGENTS.md`.
A **skill** loads only when invoked, but its `description:` line is in every session's listing.
The **hooks** in `.claude/settings.json` are the mechanical half of the rules and are described in
[docs/agents/session-hooks.md](../../docs/agents/session-hooks.md).

## Index

| Skill | Use when |
|---|---|
| `new-feature` | Implementing any feature end to end — the full loop from docs to shipped slice |
| `verify` | Before every commit; whenever asked to confirm something works |
| `design-review` | After building or changing any user-facing surface |
| `design-implementation` | Building a slice from a design canvas in `docs/design/canvases/` — the read order that keeps a drawing from overriding shipped code, and the four obligations that close the loop when a slice lands |
| `brand-voice` | Creating or reviewing brand, voice, visual, merch, vendor, or promotional collateral, and reading any run of user-facing prose for the tells that mark it as machine-written |
| `schema-change` | Editing `src/db/schema/`; anything needing new persistent state |
| `run` | Starting, waiting for, or stopping the local app; looking at a change in the real app; a dev server that died, refuses to start, or answers on the wrong port |
| `debug` | Any failing test, red CI, flaky spec, or bug report — before attempting fixes |
| `instant-navigation` | Adding or restructuring any page or layout; a `blocking-prerender-*` build failure; redirect or client-navigation surprises under Next 16's `cacheComponents` |
| `e2e-and-visual` | Adding/changing a user-facing flow or surface; maintaining Playwright functional flows and visual specs |
| `visual-triage` | Whenever Playwright reports a visual difference — decide which reference changes are expected and explain or fix the rest |
| `i18n-copy` | Writing or editing any on-screen wording; a red `pnpm check:copy`; extracting a file off the copy baseline |
| `copy-restraint` | Writing, editing, or reading past any user-facing sentence — the filter that decides whether it deserves to exist at all, and the sweep that removes explanatory, redundant, or apologetic copy |
| `adr` | Recording or superseding a significant, hard-to-reverse decision |
| `engineering-principles` | Shaping a non-trivial change; a second fix for the same failure; encoding a mistake that has happened twice (structure, then types, then a guard, prose last) |
| `triage` | Triaging the issue queue — giving untriaged GitHub issues one category and one state label, with a verified comment saying why (the model-invocable counterpart of the human-only `/mattpocock-skills:triage`) |
| `backlog-routine` | Working the `ready-for-agent` queue unattended — one ticket at a time, each built as the next layer of one running stack |
| `stacked-prs` | Cutting a branch or opening a PR while another of yours is still open — the default shape, related work or not — plus dependent chains (schema → db reader → surface), cascading rebase, bottom-up merge |
| `marketing-page` | Writing or editing public marketing pages (`/`, `/product`, `/pricing`, `/onboard`, `/switching/*`) — copy, positioning, SEO metadata, claims, pricing display |
| `switching-pages` | Adding or editing a competitive switching guide (`/switching`, `/switching/[competitor]`, `/switching/spreadsheet`) — new incumbent, coexist-led channel guide, or edits to `src/lib/public-site/migration-guides.ts` |
| `expand-content` | Covering a new dive area, or adding sites or species to the starting content — sourced denominator, templates, species copy and vetted photos, to 80% coverage |
| `commercial-outreach` | Drafting go-to-market collateral for a stakeholder conversation — the design-partner one-pager, case-study interview prep, DEMA/media pitch notes, or other prep material referenced by `docs/product/rollout.md` and `docs/product/stakeholders/commercial-and-industry.md` |

### Skills that sound alike

Each request below has one skill; the descriptions are written so no two match the same one.

| Request | Skill |
|---|---|
| A handoff **document** for a later session | `handoff` |
| Start a background agent on the work **now** | `claude-handoff` |
| One spec or a few tickets, built in this session | `implement` |
| A spec's whole ticket graph, on one integration branch | `implement-spec` |
| A roadmap or product feature, docs to shipped slice | `new-feature` |
| Writing, gather raw fragments (step 1) | `writing-fragments` |
| Writing, shape the pile paragraph by paragraph (step 2, the user argues each block) | `writing-shape` |
| Writing, walk the pile as a journey of beats (step 2, the user picks among next beats) | `writing-beats` |
| A `/switching/*` guide or `src/lib/public-site/migration-guides.ts` | `switching-pages` |
| Any other public marketing page | `marketing-page` |
| `loading.tsx`, `instant`, layouts, redirects, `blocking-prerender-*` | `instant-navigation` |
| A glossary or domain term | `domain-modeling` |
| A hard-to-reverse decision | `adr` |

`switching-pages` and `instant-navigation` do not compete: one is a guide's content, the other a
route's shell, and a new guide route uses both.

Reviewer agents (`.claude/agents/`): `design-critic` (delight principles), `dive-domain-expert`
(dive-industry correctness — required for safety-critical surfaces), `security-reviewer` (tenant
isolation, authz, data exposure — required for auth/allowlist/token/PII/export changes),
`conversion-reviewer` (persuasion/conversion quality on marketing pages and private sales
collateral — recommended after drafting or editing a marketing page, switching guide, or
`commercial-outreach` artifact), `referee-reviewer` (reads only a pull request's edits to tests,
floors, ratchets and checks — required when `## Rules changed` is not "none"). `design-critic` and `conversion-reviewer` run on `model: sonnet`, a
judgement over screenshots or copy that does not need the session's model; the two required
reviewers name the strongest model at high effort. Every reviewer's finding cites the line it
violates, labelled confirmed or possible; the two required reviewers confirm a finding only with
a `*.review.test.ts` they ran and saw fail, which the implementer turns into the regression test; the safety-critical
surfaces get two differently framed runs
([working-rules.md](../../docs/agents/working-rules.md#hard-rules)). `Explore` is not a reviewer:
it replaces the built-in scout with a read-only one on `model: sonnet` at low effort.

## Canonical source

All skill bodies live in `.agents/skills/`; Claude directories are symlinks. Local skills have
`sourceType: local` in `skills-lock.json`; only upstream entries are vendor-managed.

| Skill | Trigger |
| --- | --- |
| `ci-triage` | Diagnose a failed CI run and record its failure class. |
| `dependency-maintenance` | Update dependencies with focused compatibility evidence. |

## Maintenance

- A skill states *how* to do a recurring task; a doc under `docs/` states *what the product is
  and why*. Don't move product truth into skills — link to it.
- When a workflow changes (new CI job, renamed script, new harness), update the affected skill in
  the same commit.
- Keep frontmatter `description` fields specific about triggers — they are how sessions decide to
  load the skill. They are also the only part of a skill that **every** session pays for, whether or
  not it opens the file, which is why `pnpm check:context-budget` counts them alongside AGENTS.md
  and refuses a silent rise. Specific about the trigger, then short; the body is where the length
  belongs, because the body is loaded on purpose.
- Keep each local `SKILL.md` under about 6k characters: the steps, and one pointer line per
  supporting file in the same folder saying when to read it. Reference (incidents, tables, full
  command walkthroughs) lives in those files. An invoked skill stays in context for the rest of the
  thread, so its length is paid on every later call (H-20261014-agents-md-size).
- An upstream skill (`sourceType: github` in `skills-lock.json`) is pinned, and a
  sync overwrites it. The few lines changed locally are listed in `VENDORED_SKILL_OVERRIDES`
  (`scripts/agent-layer.mjs`) with the wording that replaced them; after a sync, `pnpm check:agents`
  names each one the sync brought back, and the fix is to re-apply that wording.
- `pnpm check:agents` (part of `check:repo`/`check`) fails on drift: a skill missing from this
  index, an index entry with no skill, frontmatter whose name doesn't match its directory or with
  no description, an unmentioned reviewer agent, a rules file without `paths:` or naming a path that doesn't exist, or a hook
  script that is missing or not wired. A red check means fix the stale reference in the same change.
