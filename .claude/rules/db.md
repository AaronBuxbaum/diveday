---
paths:
  - "src/db/**"
  - "drizzle/**"
---

# Rules for `src/db/` and `drizzle/`

The table at the end lists what a machine holds; the reasoning, incidents and the longer form of every row are in
[docs/agents/repo-checks/rules-db.md](../../docs/agents/repo-checks/rules-db.md).

## Where things are

AGENTS.md and [the route map](../../docs/agents/route-map.md) say where (schema, queries and
barrels, bookings, seating, retention, integrations). What they do not say:

- **Demo data** is a new `src/db/seed/<scenario>.ts` plus one entry in `THE_DAY`
  (`src/db/seed/schedule.ts`) in the `demo` or `history` set, never rows wedged into an existing
  scenario (ADR 20261104-seed-is-one-context-and-named-sets), and never a failure state
  in blue-mantis. Seed crew goes into `trip_assignments` with direct inserts, not through
  `setTripCrew`: that writer accepted every seeded crew unchanged, but it also queues crew notices
  and manifest pushes that a fixture should not hold. Instead, `src/db/seed/trips.test.ts` replays every
  seeded roster through `setTripCrew` and expects each one to be accepted (issue #1813).
- **Recurring trips**: every instance is an ordinary `trips` row, a deleted one leaves a skip row,
  and narrowing a cadence cancels nothing (ADR 20260810-open-ended-recurring-trips).
- **Gear**: opt-in by presence; double booking is refused by the `gear_reservations_no_overlap`
  exclusion constraint (catch 23P01), never a pre-check; service clocks inform, never gate,
  except a counter rental of life support (ADR 20260815-minimal-gear-register, amendment
  2026-10-08).
- **Buddy teams**: every act appends to `buddy_team_events` (Biome rule `buddyTeamWrite`); informs, never gates
  (ADR 20260804-buddy-teams).
- **Waiver records** are written only through `src/db/waivers/waiver-records.ts`, each function named
  for the act (Biome rule `waiverWrite`).
- **Templates are copied, then the shop's; the catalog is DiveDay's words**: a species without
  copy fails to compile (ADR 20260813-marine-life-is-diveday-copy).
- **Date interests** (`interests`, `scope = 'date'`): a row names a course or an interest
  (`interests_scope_columns`) and never creates a person (H-20260724-one-person-per-email).
- **Integrations** are sealed by `src/lib/platform/secret-box.ts`; OAuth state is single-use and bound to
  shop and person.

## Two kinds of module

- **A table module** (`src/db/<area>/<table>.ts`; the areas are the feature areas, ADR 20261121-feature-areas) holds a table's rows and the transitions on them, named
  by the transition (`record`, `mark`, `issue`, `claim`, `release`, `consume`, `restore`,
  `cancel`, `edit`), never `update` or `save` (`check-architecture.mjs` rule 7).
- **A surface reader** (`src/db/<area>/<surface>.ts`; Today's are in `src/features/day/today`) answers one page's
  question in one call. Every staff `page.tsx` reads through `requireShopSurface` plus exactly one
  `@/db/*` module, its reader; permissions and constants the page needs come back from it
  (`check-architecture.mjs` rule 6). The trip page's readers (`trip-page.ts`, over `trip-overview.ts` and
  `trip-guests.ts`; `trip-prep.ts`) are not in the `@/db/trips/trips` barrel, which holds only the departure aggregate. It detects nothing of its own (a rule lives in `src/lib`, once) and returns
  codes and data, not a sentence: `src/db` may not value-import `@/i18n/messages` or
  `@/i18n/staff-messages`, and `src/lib` may not value-import `drizzle-orm` (`scripts/check-architecture.mjs`
  seams; files that still do are banked in `scripts/ratchets.json`, and a new one fails). An outbound
  message's words live in its renderer under `src/lib/messages/notifications/` (`waiver-text.ts`,
  `staff-push.ts`, …); the db sender passes the recipient's locale and the facts. A
  page that needs a rule from Today's queue takes the small file below it (`src/lib/day/today-kinds.ts`,
  `today-urgency.ts`, `roll-call-gaps.ts`), not the queue, which no `src/db` module may import.

## Rules

- **Change the schema through the schema-change skill**: `pnpm db:generate --name`, then before
  you push run the four coverage guards by path (the **verify** skill's checklist, step 3). `drizzle/`
  is generated (settings deny editing it). Its first folder is the baseline (ADR 20261121-one-baseline-migration).
- **A column that defaults to now uses `appNowTimestamp`** (`src/db/schema/columns.ts`): the
  database default stays for raw SQL and a Drizzle insert takes the app clock, so a row made under a
  pinned `DIVEDAY_CLOCK` carries it; `schema-clock-default.test.ts` refuses a bare `.defaultNow()`.
  A test that reads "the latest" calls `advanceClock` (`src/test/clock.ts`) between writes.
- **There is no legacy**: drop what nothing writes, delete code that only tolerates old rows, write
  no backfill or dual-read for pre-pilot data (H-20260815-no-legacy). It does not relax the destructive-migration
  guard (`-- diveday:allow-destructive <rule> <table>.<column>: <why>`) or H-20260730-evidence-retention-period-deletion's retention and
  erasure promises, and it never justifies dropping a column a serving release still reads: remove
  the schema declaration in one release, drop the column in the next (the guard refuses a
  `drop-column` marker while the previous release or this branch still declares it; while pre-pilot
  the previous-release half is skipped, so the drop ships with the code change). It expires when Aaron says the first pilot shop has real divers.
- **Every delete is soft**: `deleted_at`, a partial index over live rows, `deleted_at is null` in
  every live read (ADR 20260820-every-delete-is-soft). On screen the word is still "Delete"
  (the `softDelete` lint rule); a publish toggle is "Hidden". The exceptions are legal erasure
  (`people.anonymized_at`) and machinery nobody pointed at.
- **`people` and `trips` are views of live rows** (`live_people`, `live_trips`). The tables are
  `peopleWithRemoved` and `tripsWithDeleted`: writes, row locks, grouped reads. Every read of a
  table says which rows it means, `isNull(<table>.deletedAt)` in the same statement or
  `includingRemoved(…)`/`includingDeleted(…)` around it (the `removedRowsRead` lint rule).
- **A db test runs on a real database**: mock the framework edge (`next/*`, the session, provider
  HTTP via `src/test/fakes.ts`), never `@/db/*`; a lock or race guard gets a `*.postgres.test.ts`
  ([testing.md](../../docs/engineering/testing.md#what-each-layer-is-for)).
- **A column that references `people` gets one row in `src/db/people/person-columns.ts`**: its kind, what a
  merge does with it, what an erasure does (`erase`; an `actor` defaults to `keep`), and whether a
  diver's own export reads it as theirs by person id (`export`: `own` or `withheld` with a reason;
  a `subject` states it, a withheld `crew` row says why; reads by booking id are outside it). A plain `delete` needs no statement in `anonymize.ts`: the registry runs it.
  `person-columns.test.ts` fails with the column's name until it has a row,
  `erasure-registry.test.ts` until its fate matches the sweep it names, and
  `export/registry.test.ts` until the diver export reads exactly its `own` columns (issue #2724). **A person is minted only by `createPerson`** (`src/db/people/people.ts`), which writes
  `people.origin` and the roles: the `personInsert` lint rule.
  **A reader of `bookings.status` says `seatHeld` or `seatNotCancelled`**, never a hand-typed
  `ne(..., "cancelled")`: the `seatStatus` lint rule (`scripts/lint-rules/seatStatus.grit`, issue #2758).
- **Tenant isolation**: every domain table carries `shop_id` and every query filters by the
  session's shop; personal or medical data, export/import and token flows get a
  `security-reviewer` review.

<!-- Held by a machine: generated by scripts/rule-tables.mjs from RULE_FILES; pnpm regen rewrites it -->
## Held by a machine

| Holder | Holds |
| --- | --- |
| pnpm check:db-concurrency | A function that can receive a database **transaction** may not fan its queries out with `Promise.all`. |
| pnpm check:migration-graph | Do the committed migrations still form a single-headed graph? |
| pnpm check:migrations | One invariant: **a migration may not break the deployment that is still live while the new one builds.** |
| pnpm check:time-id-order | No list is ordered by a timestamp and then a random id alone. |
| Biome rule `buddyTeamWrite` | change a buddy team through @/db/boarding/buddy-teams, which appends the buddy_team_events row in the same transaction as the member write. |
| Biome rule `eventScope` | this read of an append-only event table names no shop. |
| Biome rule `markOrder` | order roll-call marks through @/db/boarding/roll-call-order: orderBy(...newestMarkFirst(marks)) or oldestMarkFirst(marks) for a timeline, auditMarkFirst(marks) for an audit trail, isNewerMark(newer, older) in a no-newer-mark anti-join; in memory, compareMarkOrder from @/lib/boarding/roll-call. |
| Biome rule `personInsert` | mint a person through createPerson(tx, { shopId, fullName, email, phone, origin, roles }) from @/db/people/people, which writes people.origin and the roles with the row. |
| Biome rule `removedRowsRead` | this reads a table that still holds removed people or deleted departures. |
| Biome rule `seatLock` | lock booking rows through @/db/bookings/seat-locks. |
| Biome rule `seatStatus` | use seatHeld (seats still held) or seatNotCancelled (everyone not cancelled, a no_show included) from @/db/trips/trips instead of hand-typing ne() on bookings.status. |
| Biome rule `unfilteredTable` | read the half you mean through its view: fareCheckouts or tipCheckouts, seatMarks or crewMarks, diverActivityEvents (all from @/db/schema). |
| Biome rule `waiverWrite` | write a waiver record through @/db/waivers/waiver-records, whose functions are named for the act (issue, sign, seal, supersede, answer a referral, erase), and import waiverRecords under its own name. |
<!-- end of generated table -->
