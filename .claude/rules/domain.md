---
paths:
  - "src/lib/**"
  - "src/features/**"
---

# Rules for `src/lib/` and `src/features/`

Framework-free domain logic and the feature modules. `node scripts/rule-tables.mjs domain` prints what a machine holds; the
reasoning no refusal message carries is in
[docs/agents/repo-checks/rules-domain.md](../../docs/agents/repo-checks/rules-domain.md).

- **Before you change an area, read the Invariants in its README**, `src/features/<area>/README.md`:
  they bind `src/lib/<area>/` and `src/db/<area>/` too. A changed invariant is edited there, in the
  same change.
- **Before you add a concept**: it goes in the area it serves, `<area>/<concept>.ts` or a folder whose
  `index.ts` is its door (ADR 20261121-feature-areas; `pnpm check:repo architecture`).
- **`app → features → lib/db`, one way**, and `src/lib` takes only *types* from `src/db`; a
  loader that reads is a `src/db` function or a feature module: `pnpm check:repo architecture`.
- **`src/lib` and `src/db` return codes, not sentences**; a registry feeding the UI holds bundle
  keys: `pnpm check:repo copy` (ADR 20260731-domain-layer-copy-leaks). Only a renderer (the page,
  `src/lib/messages/notifications/**`, the export file, the palette answer) value-imports
  `src/i18n`; the rest returns a `Copy` (`src/lib/platform/copy.ts`).
- **Every formatter takes a required `timeZone`**; a value with no instant says `"UTC"`
  (`src/lib/time/calendar-date.ts`): Biome rule `timezone`.
- **A formatted date or time is one unit**, joined by `keepUnitsWhole` (`src/lib/time/date-parts.ts`)
  with U+00A0 inside; a test matches it with a string query or a regex that spells `\s`.
- **A rule stated as an invariant gets a property test** beside its module
  (`<module>.properties.test.ts`, `property()` from `src/test/property.ts`; docs/engineering/testing.md#property-tests).
- **`src/proxy.ts` is convenience, not the auth boundary.**
- **Nothing in `src/lib`, `src/db` or `src/i18n` imports Today** (`src/features/day/today`); take the
  small file below it: `today-kinds.ts`, `today-urgency.ts`, `today-job.ts`, `roll-call-gaps.ts`,
  `closeout-kinds.ts`, `blockers.ts`, `seat-sailed.ts`, `shop-day.ts`. The open head counts have one
  detector, `src/features/boarding/roll-call-gaps.ts`.
