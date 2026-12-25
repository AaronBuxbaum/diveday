---
paths:
  - "src/db/**"
  - "drizzle/**"
---

# Rules for `src/db/` and `drizzle/`

`node scripts/rule-tables.mjs db` prints what a machine holds; the reasoning and incidents no refusal message carries are in
[docs/agents/repo-checks/rules-db.md](../../docs/agents/repo-checks/rules-db.md). An area's own
invariants are in its README, `src/features/<area>/README.md`: read it before you change the area.

## Where things are

- **Demo data** is a new `src/db/seed/<scenario>.ts` plus one entry in `THE_DAY`
  (`src/db/seed/schedule.ts`) in the `demo` or `history` set, never rows wedged into an existing
  scenario (ADR 20261104-seed-is-one-context-and-named-sets), and never a failure state
  in blue-mantis. Seed crew goes into `trip_assignments` with direct inserts, because `setTripCrew`
  also queues notices.
- **Recurring trips**: every instance is an ordinary `trips` row, a deleted one leaves a skip row,
  and narrowing a cadence cancels nothing (ADR 20260810-open-ended-recurring-trips).
- **Gear**: opt-in by presence; double booking is refused by the `gear_reservations_no_overlap`
  exclusion constraint (catch 23P01), never a pre-check; service clocks inform, never gate,
  except a counter rental of life support (ADR 20260815-minimal-gear-register, amendment
  2026-10-08).
- **Integrations** are sealed by `src/lib/platform/secret-box.ts`; OAuth state is single-use and bound to
  shop and person.

## Two kinds of module

- **A table module** (`src/db/<area>/<table>.ts`) holds a table's rows and the transitions on them,
  named by the transition (`record`, `mark`, `issue`, `cancel`, …), never `update` or `save`
  (`check-architecture.mjs` rule 7).
- **A surface reader** (`src/db/<area>/<surface>.ts`) answers one page's question in one call, and a
  staff `page.tsx` reads through `requireShopSurface` plus exactly that one module
  (`check-architecture.mjs` rule 6). It detects nothing of its own (a rule lives in `src/lib`, once)
  and returns codes and data, not a sentence; an outbound message's words live in its renderer under
  `src/lib/messages/notifications/`.

## Rules

- **A changed lock, or changed statement order, in a seat or roll-call writer**: the **verify-seat-races** skill.
- **Change the schema through the schema-change skill**, then before you push run the four coverage
  guards by path (the **verify** skill's checklist, step 3). `drizzle/` is generated.
- **A JSON column is `jsonOf(name, shape)`** (`src/db/schema/json.ts`; the `bareJsonb` lint rule), a
  `z.strictObject`. A crew mark or a signed waiver must always save: its shape is `z.object` with
  `wordOf` for listed words, so an unknown key or word is stored as given.
- **A test that reads "the latest" calls `advanceClock`** (`src/test/clock.ts`) between writes.
- **There is no legacy**: drop what nothing writes, delete code that only tolerates old rows, write
  no backfill or dual-read for pre-pilot data (H-20260815-no-legacy). It does not relax the
  destructive-migration guard, whose refusal names the way through, or
  H-20260730-evidence-retention-period-deletion's retention and erasure promises. It expires when
  Aaron says the first pilot shop has real divers.
- **Every delete is soft**: `deleted_at`, a partial index over live rows, `deleted_at is null` in
  every live read (ADR 20260820-every-delete-is-soft). On screen the word is still "Delete"
  (the `softDelete` lint rule); a publish toggle is "Hidden". The exceptions are legal erasure
  (`people.anonymized_at`) and machinery nobody pointed at.
- **`people` and `trips` are views of live rows**; the tables are `peopleWithRemoved` and
  `tripsWithDeleted`, for writes, row locks and grouped reads. Every read of a table says which rows
  it means (the `removedRowsRead` lint rule).
- **A db test runs on a real database**: mock the framework edge (`next/*`, the session, provider
  HTTP via `src/test/fakes.ts`), never `@/db/*` (`check:db-mocks`); a lock or race guard gets a `*.postgres.test.ts`
  ([testing.md](../../docs/engineering/testing.md#what-each-layer-is-for)).
- **A column that references `people` gets one entry in its table's `people` facts**
  (`src/db/schema/facts/`): its kind, and what a merge, an erasure and the diver's own export do with
  it. `tsc` and the registry tests name what is missing.
- **Tenant isolation**: every domain table carries `shop_id` and every query filters by the
  session's shop (`src/db/platform/cross-shop.sweep.test.ts`, `tenant-keys.test.ts`); personal or
  medical data, export/import and token flows get a `security-reviewer` review.
