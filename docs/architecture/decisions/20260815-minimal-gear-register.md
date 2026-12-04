# 20260815-minimal-gear-register — Add an opt-in, presence-based gear register beneath rental fit, never replacing it

- **Status:** Accepted (2026-08-20)
- **Date:** 2026-08-15

**Accepted 2026-08-20** by product-owner instruction ("I want to build the Gear system…
having all the features a dive ship might care about"), which is the roadmap-§3 reversal this
record existed to put in front of him. Built the same day; the **2026-08-20 amendment** at the
bottom records where the build deliberately extended or corrected this record. Scope with
[20260815-outbound-integration-webhooks-and-zapier](20260815-outbound-integration-webhooks-and-zapier.md)
in mind — the register is designed to be that ADR's first genuinely new payload, not built in
isolation and retrofitted onto it later; that ADR's `gear_item.*` events remain gated on its own
acceptance.

## Context

M5 deleted item-level equipment inventory on purpose: *"DiveDay tracks sizes, not individual
items; assignments and service history were removed outright."* `rental_fit_profiles`'s own schema
comment still states the invariant directly — *"the shop tracks no equipment inventory... never a
reservation of a particular item."* A real DiveShop360-shop inquiry (2026-08-15) named exactly this
gap unprompted (what's out, when it's due back, avoiding double-booking), and
[competitive-analysis.md](../../product/archive/assessments/competitive-analysis.md#what-blocks-the-purchase)
already calls the absence of item tracking a disqualifier for the classic gear-heavy shop.

Constraints a lower-context agent must not miss:

- **Not every shop needs this.** A boat-charter or course-only shop with no numbered rental fleet
  must see nothing new — explicit product-owner instruction this session, and the same posture the
  [boat-resource-model ADR](20260804-boat-resource-model.md) already established for boats
  ("single-boat shops... are never forced to manage a resource they don't have").
  `rental_fit_profiles` (sizes) is the universal, always-on layer; this register is strictly
  additive beneath it.
- **Double-booking is a real correctness problem, not just a UX gap** — the same class of bug
  AGENTS.md's transaction-concurrency rule and the real-Postgres CI job
  ([20260806-real-postgres-ci-job](20260806-real-postgres-ci-job.md)) already exist to catch for
  booking-capacity oversell. A gear reservation needs the same database-level guard, not an
  application-level check two staff members can race past.
- **A shop has exactly one waiver, versioned shop-wide, never per-title** (`waiver_templates`'s
  unique index and its CR-015 fix comment) — a printed "rental ticket" is not a second waiver, and
  this ADR does not propose one.
- Vision bounded this explicitly (this session's edit): gear rental only, never selling
  (retail/barcode inventory) or repairing (work orders)
  ([vision.md](../../product/vision.md#non-goals-for-now)). **The repair half was reversed on
  2026-10-08** by [20261008-gear-work-orders](20261008-gear-work-orders.md): the bench is a
  sibling surface to this register and writes its service clocks. Selling stays declined.

## Decision

**A gear register is opt-in by presence, not a settings flag: a shop with zero `gear_items` rows
sees no new UI and its prep list is generated exactly as today. Adding the first item is what turns
it on.**

### Schema (expand-only)

```
gear_items
  id                uuid PK
  shop_id           uuid FK → shops, not null
  kind              RentableItemKind (reuse src/lib/gear/rentals.ts's existing enum)
  label             text not null              -- the shop's own tag, e.g. "BCD #14"
  size              text                       -- optional; mirrors rental_fit_profiles' size fields
  status            gear_item_status not null default 'in_service'
                       ('in_service' | 'needs_service' | 'retired')
  service_note      text                       -- staff free text, set alongside 'needs_service'
  created_at        timestamptz not null default now()
  unique (shop_id, label)

gear_reservations
  id                uuid PK
  gear_item_id      uuid FK → gear_items, not null
  booking_id        uuid FK → bookings, not null
  reserved_from     date not null
  reserved_until    date not null
  returned_at       timestamptz                -- null while still out
  created_at        timestamptz not null default now()
  check (reserved_until >= reserved_from)
  -- the double-booking guard, enforced in the database, not just in application code:
  exclude using gist (
    gear_item_id with =,
    daterange(reserved_from, reserved_until, '[]') with &&
  ) where (returned_at is null)
```

### The pieces, mapped to what was actually asked for

- **Manage and track rental reservations** — `gear_items` + `gear_reservations`, above. A staff
  surface at `/shop/[shopSlug]/gear` lists items, their current reservation if any, and status.
  (The sketch here originally said "new feature module, per
  [20260730-feature-module-contracts](20260730-feature-module-contracts.md)" — superseded by the
  build amendment below: the shipped boundary is `src/lib/gear/gear.ts` + `src/db/gear/gear.ts`, no
  `src/features/gear`, because Today's gear rows live in `src/features/day/today/today-reader.ts` and `src/db` may not
  import `src/features`.)
- **Payments** — no new payment machinery. A reservation attaches to the same
  `order_line_items` row (`kind: "rental"`) the booking already creates; the reservation is a
  *fulfillment* record, never a billing record. Nothing here touches Stripe.
- **Print rental tickets** — a printable per-booking view listing assigned units and sizes, same
  print pattern already used for the offline-manifest print view. Explicitly **not** a second
  waiver — signing stays the existing shop-wide waiver, unchanged. If a shop wants an
  equipment-specific liability addendum, that's a separate decision (a second template type,
  against the CR-015 invariant) and is out of scope here, not silently solved by inventing one.
- **What's out and when it's due back** — a Today-queue row for "due back today," reusing
  `src/features/day/today/today.ts`'s existing assembly pattern, plus the `/gear` list's own filter.
- **Avoid double booking** — the `EXCLUDE USING gist` constraint above, enforced at the database
  layer. Ships with its own real-Postgres CI coverage racing two concurrent reservation attempts
  for the same unit, mirroring the existing `FOR UPDATE` seat-oversell test.
- **Service-due** — the `needs_service` status plus a staff note. Deliberately not a work-order
  object: no parts, no labor, no billing, no repair-ticket lifecycle — that stays declined
  ([vision.md](../../product/vision.md#non-goals-for-now)).

## Alternatives considered

- **A settings boolean to turn the register on** — rejected: a second source of truth (a populated
  item list with the flag off, or an empty list with it on) for no benefit over "the list is the
  truth."
- **Reservation scoped to the trip, not a date range** — rejected: a rental window can start before
  or run past a single trip (a multi-day course, an item picked up early), and "avoid double
  booking" needs a real range, not a trip-shaped proxy.
- **Application-level double-booking check only** — rejected for the same reason
  AGENTS.md's transaction-concurrency rule exists: a race between two staff assigning the same unit
  is exactly the bug class only a database constraint closes for good.
- **Extending `rental_fit_profiles` in place** rather than adding new tables — rejected; that
  table's own comment states it is "never a reservation of a particular item," and item-level
  checkout/return is a different lifecycle that would corrupt that invariant for shops that never
  opt in.

## Consequences

- **Easy:** a shop that never adds a gear item sees zero UI change and zero migration risk to its
  existing prep-list flow; billing is free (reuses existing rental order lines); the register is
  designed as the read-API's first new payload, not a second integration project.
- **Hard / new:** the exclusion-constraint migration and its concurrency test are genuinely new
  work; a staff gear-management route is a new feature module with its own i18n keys in every
  locale (en-US and es-ES together, per AGENTS.md).
- **Commits us to:** `rental_fit_profiles` (sizes) staying the universal always-on layer;
  `gear_items`/`gear_reservations` staying strictly optional and never required to answer "what
  size does this diver need."
- **Explicitly out of scope, flagged rather than solved:** a second, equipment-specific waiver
  template (blocked on the one-waiver-per-shop invariant); full work-order/repair tracking
  (already declined).
- **Escape hatch:** a shop that stops using the register can archive every item (`status: retired`)
  and falls back to sizes-only with no data loss — reservations simply stop being made. If nobody
  ever adopts it, the cost of leaving is two dormant tables.
- **On acceptance (not before):** move roadmap §3 from "open work" to "in progress," and add
  `gear_items.csv` / `gear_reservations.csv` to `src/lib/records/export.ts`'s manifest.

## 2026-08-20 amendment — what the build extended or corrected

Accepted and built in one stroke; five places the shipped shape deliberately differs from the
schema sketch above, each for a reason worth keeping:

- **A service *history*, not a flag.** `gear_item_status`'s `needs_service` + note survive as the
  "pulled off the wall" state, but the register's real service answer is a third table,
  `gear_service_events` — append-only care events (`service` | `hydro_test` | `visual_inspection`
  | `o2_clean` | `note`), each carrying the `next_due_on` deadline staff set for that clock. The
  newest event of a kind *is* that clock; nothing is denormalized onto the item row. This is what
  "what's due for service" actually means for a dive fleet: a tank runs two independent
  compliance clocks (US DOT hydro every five years, annual VIP) plus an O2-clean renewal, and a
  shop wants the printable history as proof of care. Not a work order *here* — no parts, no labor,
  no billing on a care event (`src/lib/gear/gear.ts` holds the interval conventions; the form suggests,
  staff decide). Work orders themselves arrived beside the register on 2026-10-08
  ([20261008-gear-work-orders](20261008-gear-work-orders.md)), and collecting a ticket is now one
  of the things that writes a `gear_service_events` row.
- **Register-only kinds stay explicit.** `gear_item_kind` is the prep list's eight (including
  `boots`, which the original sketch's "reuse `RentableItemKind`" would have dropped) plus
  `tank`, `drysuit`, `hood`, `gloves`, `torch`, `dpv`, `smb`, `reel`, `camera`, `nitrox_analyzer`,
  `o2_kit`, and `other`. These categories are inventory vocabulary, not rental-fit or prep
  vocabulary; `other` remains the genuine catch-all. New categories follow the same total enum,
  ordering, service-clock, and localized-label records rather than a second taxonomy.
- **`shop_id` on every table.** The sketch's `gear_reservations` had none; every domain table
  carries it (tenancy + the delete-path coverage tests force the decision anyway).
- **No feature module.** The sketch said `src/features/gear`; the shipped shape is
  `src/lib/gear/gear.ts` + `src/db/gear/gear.ts`, because the Today queue's gear rows live in
  `src/features/day/today/today-reader.ts`, and `src/db` may not import `src/features` (the one-way layering
  `pnpm check:architecture` enforces). The surface is ordinary app routes at
  `/shop/[shopSlug]/gear`, like every other pillar's.
- **Reservations cascade from bookings and items** (`ON DELETE CASCADE`) rather than blocking
  them — a deleted booking frees its units, and pre-pilot (H-20260815-no-legacy) nothing mourns the row. A
  unit's own delete is offered only as the mistyped-row eraser, with an undo toast; the register's
  history-preserving exit stays `retired`.

Same-day review findings folded in before merge (dive-domain + security reviews, 2026-08-20):
a lapsed window splits on the handover stamp — a checked-out unit reads **overdue** (a phone
call) while a never-collected one reads **never picked up** and is closed by *release*, never a
fabricated return; the prep picker refuses to offer a unit that is physically out on a lapsed
window (it isn't on the wall) while a never-collected claim doesn't block; cancelling a booking
releases its un-collected units in the same transaction as the capability revoke; check-out is
conditional on the stamp being empty so a double-tap cannot rewrite when a unit left; the prep
picker words a unit's lapsed or looming bench clock in the option itself (informing at the
moment of the pick); and the assign action pins the booking to its trip so a stale tab cannot
bind another departure's booking to this one's window.

What shipped beyond the sketch's list, all inside its bounds: check-out/return stamps on the
reservation (`checked_out_at` / `returned_at`, so "reserved" and "out the door" stay
distinguishable and the returns panel has something to close), the prep page's assignment panel
(size-ranked suggestions from the diver's own fit; the window derived server-side from the trip),
three Today rows (`gear_overdue`, `gear_due_back`, `gear_service_due` — close-out leftovers come
free), `gear_service_events.csv` beside the two CSVs named above, and the seeded demo fleet.
The printable per-booking rental ticket named under "The pieces" was **not** built — the prep
page's assignment list prints with the packing list, and a per-booking ticket is filed as a
follow-up rather than silently dropped.


## Amendment 2026-08-20 — the print slip, and the second clock

Two pieces this ADR scoped and the first slice deliberately left out, both now
built at the product owner's direction.

**The per-booking rental slip** (`/shop/[shopSlug]/trips/[id]/prep?diver=<bookingId>`).
Reached from the assignment row it is about, and only once that row has units on
it — a slip listing nothing is a wrong slip, not a short one. It says what the
diver has and when it is due back, and deliberately nothing else: no signature
line, because one shop-wide waiver is an invariant (CR-015) and a second
signed-looking slip is the fastest way to blur it; no money, because billing
lives on orders and a rental with no total beside one that has a total teaches a
staffer to look for one here. An e2e test asserts both absences on the slip
itself.

**Dual-clocked service intervals.** Manufacturers publish months *or* dives and
mean whichever comes first (ScubaPro: 24 months or 100 dives), and a rental
regulator in season reaches the dive number long before the date. A service
event may now carry `next_due_dives` beside `next_due_on`, and `gearServiceState`
reads the two together.

Three properties of that second clock are load-bearing:

- **It only escalates.** A unit under its dive count is not thereby fine — its
  date can still have passed — because "whichever comes first" is not "instead
  of".
- **The count is derived, never stored.** It sums the planned dives of the
  departures a unit came back from since its last service, so it cannot drift
  from the reservations it is read out of.
- **It is a floor, and every surface says so.** It counts the rentals the shop
  wrote down; a unit handed over on a handshake counts as zero. That is the
  right direction to be wrong in: a clock that runs slow tells a shop to service
  something they already did, where one that ran fast would quietly clear a
  regulator past its interval. Nothing gates on it — the register informs, as
  the original decision says.

A dive interval with no date beside it is **refused** rather than dropped: the
two are compared together, and a staffer who typed 100 and got silence would
have no way to tell it had not taken.

The open question this cannot answer is whether shops keep the register faithfully
enough for the count to mean anything. That is now §C3 of the first-call script,
and the answer changes how loudly this should be presented — or whether it earns
its place at all.


## Amendment 2026-08-21 — `retired` is gone; deleting a unit is the soft delete

Three things above are superseded by [20260820-every-delete-is-soft](20260820-every-delete-is-soft.md),
on the product owner's call: the `gear_item_status` sketch's third value, the
"escape hatch" that told a shop to retire every unit, and the 2026-08-20
amendment's line that "the register's history-preserving exit stays `retired`".

`gear_item_status` is now two values, `in_service` and `needs_service`. What
`retired` described — a unit the shop still owns, still has history for, and
will not rent again — turned out to be a soft delete wearing a word that ADR
ships banned: it kept the row, kept the service events, and dropped the unit out
of every picker, which is what `deleted_at` does for every other entity. So
`gear_items` carries `deleted_at` + `deleted_by_person_id` and a live-rows-only
partial index (the unique tag index too, so deleting "BCD #14" frees the tape
for the unit that replaces it and a restore is refused rather than doubling it),
every register read filters on it, and the escape hatch is *delete every unit*,
which loses nothing.

**Deleting refuses a unit that is still provisioned** — reserved for a day still
to come, or out on a rental now — the same call `deleteTrip` makes for a
departure with a roster, and for the same reason: hiding the unit would leave a
diver's assignment pointing at kit nobody can find. A lapsed claim nobody ever
collected does not block, matching what `listAvailableGearUnits` already
believes about where that unit physically is. The refusal is not a silent
no-op: it lands beside the Delete control naming the reservation that holds
the unit, worded from the page's own read so no diver's name rides in a URL.

The way back is the register's **Deleted** view, whose action is **Restore** —
without it the undo would last as long as a toast, and the unit's own URL is a
404 the moment it is deleted.


## Amendment 2026-08-23 — a deleted unit's record stays readable, and that is the rule

The line above — "the unit's own URL is a 404 the moment it is deleted" — was
never a decision, only a consequence of `getGearItemDetail` carrying the
register's live-rows filter. It is now decided the other way, on the product
owner's call (issue #614): **a deleted record stays readable.**

The case is ordinary counter work. A shop deletes "Reg #4"; six months later a
customer asks when that regulator was last serviced. The service events and the
rental windows are still attached — that is the entire reason the delete is
soft — but with the record 404ing, the only way to read them was to restore the
unit onto the live register, where it immediately re-enters every picker, and
delete it again. Two writes and a window of wrong state to answer a question.

`getGearItemDetail` therefore drops `liveGearItem()` and reports `deleted_at`
instead, and the record branches on it: a Deleted badge in the header, the
clocks and the unfolded service history, the rental record without its
actions, and **no write form at all** — every writer in `src/db/gear/gear.ts`
refuses a deleted row, so a rendered form would be a control that cannot work.
The Status card becomes the one act left, Restore, where Delete was.

**The general rule, which is why this is in an ADR and not a comment:** a
soft-deleted entity's own record page stays readable, read-only, with the way
back on it. Every *other* read stays live-rows-only — the deleted unit is
un-assignable, un-searchable and un-countable, and nothing about this touches
what a delete does to the rows. The diver roster has worked this way since its
Deleted view landed; gear was the outlier, and the two pillars disagreeing is
what made the next entity a coin flip rather than a choice. A new entity copies
this shape.

The word on screen is still **Delete** and **Restore**
([20260820-every-delete-is-soft](20260820-every-delete-is-soft.md)), and the
page carries no sentence reassuring the reader which history survived: the
history is on the page, which is a better answer than a caption about it.

## Amendment 2026-08-25 — bookingless counter rentals are a holder shape, not a frontend yet

A pilot shop reported that renting a unit to someone who is not on a boat that
day is ordinary counter work. The product owner accepted that need, but was
specific about sequencing: **model it now; do not add a walk-in-rental form or
any significant frontend admission yet.** A shape with no writer is intentional
here, not an unfinished UI.

`gear_reservations` now has nullable `booking_id` and nullable `person_id`,
backed by a one-holder check: exactly one is present. Both shapes retain the
existing non-null, inclusive `reserved_from`/`reserved_until` window:

- a booking-held reservation uses `booking_id` and remains the prep-flow shape;
- a counter rental uses `person_id` and has its own explicit window.

The existing `gear_reservations_no_overlap` exclusion constraint is untouched:
it correctly arbitrates a physical unit and date window without needing to know
which holder shape produced the reservation. There is no backfill because the
product is pre-pilot.

This changes no money behavior. A reservation remains a **fulfillment** record,
never a charge: a future counter-rental flow will use the existing staff-invoice
and `order_line_items` machinery for rental money, rather than growing prices or
payments onto `gear_reservations`. Shop and diver exports preserve the direct
person holder when one exists.

The first-call script continues to ask how often counter rentals occur. That
frequency decides whether the deliberately deferred staff flow is worth opening;
it does not reopen the data-model decision.

## Amendment 2026-10-08 — counter rentals get their writer and their screens

The product owner asked for the deferred flow (2026-10-08): renting units at the counter to
somebody who is not on a boat, end to end. The 2026-08-25 holder shape is unchanged; this
amendment records what was built on it and the calls the build made.

- **The writer** is `createCounterRental` in `src/features/gear/gear-counter-rentals.ts`. It takes the same
  per-unit advisory lock as `reserveGearUnit`, refuses a unit that is deleted or not in service,
  and leaves the double booking to `gear_reservations_no_overlap` (23P01, naming the unit that
  lost). A rental may not start before the shop's today and runs 31 days at most
  (`src/lib/gear/counter-rentals.ts`); 20 units is the most one rental lends.
- **A counter rental is the person-held rows written in one transaction**: same shop, same
  `person_id`, same `created_at` (the transaction's `now()`). No grouping table: the ticket's id
  is any of its reservation ids, and the set acts (hand over, return with one outcome, release
  what was never collected) mirror the trip set's.
- **Money goes through `createOrder`, as promised.** One `rental` line per unit with a price
  above zero, prefilled from `shops.rental_pricing` times the days and editable; a zero total,
  or "Send an invoice" left off, raises no order. When the picks are exactly one of each core
  kind the shop offers and the shop prices a set, one set line replaces those units' lines,
  prefilled at the set price times the days; the action re-checks the set against what it
  wrote before billing it. Sending it is owner/manager work behind the
  a connected Stripe account, like the new-order form; renting itself stays
  any-staff (H-20260724-initial-gear-policy-sizing). The rental is written first and the invoice only after it stands, so the
  one partial outcome is Stripe failing, which leaves the rental and says so.
- **Two columns were added.** `gear_reservations.order_id`, nullable, a link and never money:
  nothing else can say which invoice billed a rental, and the order page needs its way back to
  the ticket. It is written only by `linkCounterRentalOrder`, which refuses a booking-held row
  and an order for a different person, and while it is set the rental cannot be released (a
  released rental drops off the ticket the invoice points at; the invoice is voided first, on the
  order).
  `gear_reservations.dives_logged`, nullable, 0 to 200: the dives the person said they did,
  asked at the return and optional.
- **The ticket** (`/shop/[shopSlug]/gear/rentals/[ticketId]`) prints like the trip slip, with
  the slip's absences: no signature line, no money. On screen it links the order.
- **Reads that see counter rentals**: the register's groups, a unit's record, Today's due-back
  and overdue rows and the service concerns all join the holder as
  `coalesce(bookings.person_id, gear_reservations.person_id)`. Trip-scoped reads (prep,
  manifests, a departure's assignments) stay booking-only by construction, with one line of
  information: a booked diver holding units on a counter rental over the departure's window has
  "Has … on a counter rental until …" on their Gear tab row. No count moves for it.

Then the dive-domain and security reviews of PR #2256 (2026-10-08) added the counter's safety
rules. A boat has a crew that checks every diver's card and every regulator at the dock; across
the counter nobody does, and the unit is gone for days.

- **Life support needs a verified card.** The life-support kinds are regulator, BCD, tank, dive
  computer, drysuit, DPV, O2 kit and nitrox analyzer (`COUNTER_LIFE_SUPPORT_KINDS` in
  `src/lib/gear/counter-rentals.ts`); everything else (mask, fins, boots, wetsuit, hood, gloves, torch,
  SMB, reel, camera, lead, other) is soft goods and goes to anybody. Renting any life-support
  kind needs a certification that passes `validVerifiedCertification`, the predicate boarding
  reads, so a pending card, a self-declaration or a "no card" declaration clears nothing. A
  drysuit also needs the drysuit specialty card (`holdsSpecialtyCard`). The refusal is the
  writer's (`not_certified`, `no_drysuit_card`), worded on the form, and the form shows the
  person's highest verified level, cards still waiting for review, and whether they are a minor
  on the first day.
- **The way past it is "Card seen", and it is the diver record's own act.** A staffer holding the
  card writes its agency and number and certifies it in one step
  (`recordCounterRentalCardSighting`), which records them as the reviewer and when. There is no
  bare attestation tick: a tick records nothing anybody can check with the agency afterwards
  (ADR 20260804-card-evidence-is-the-number).
- **The service screen: the one place a service clock gates.** Everywhere else a clock informs and
  the dock decides (H-20260724-initial-gear-policy-sizing). At the counter there is no dock, so a life-support unit is refused
  (`unit_needs_service`) when it is kept back the way a departure's proposals keep a unit back
  (`gearServiceKeepsUnitBack`: an overdue clock or an open service concern), with the clock read
  **as of the window's last day**. A flagged soft-goods unit sorts last on the form and goes only
  with its own "Lend anyway" tick (`unit_needs_confirm`). This exception is the counter's alone;
  trip assignment is unchanged.
- **Dives on a counter rental** count on the unit's dive clock when the return says how many
  (`dives_logged`), dated by the window's first day, and count nothing when it does not: a floor,
  like the trip side's planned dives.
- **Counter tanks are air only, for now.** Superseded by the 2026-10-16 amendment below: a
  counter tank now records its fill, and EANx is gated on a nitrox card.
- **The counter says the person's waiver, and never waits on it** (H-20261008-counter-rental-waiver-informs, issue #2261; this
  bullet called it a known gap until 2026-10-10). The one shop-wide waiver (CR-015) is signed once
  and belongs to the person, whichever booking or person-scoped link it was signed on, so the
  counter reads the same `shopWaiverStanding` the diver record does
  (`counterRentalWaiverStandings`). The ticket and the Rentals list say the standing when it is
  short of signed, and the ticket offers the person's waiver link where a link is the fix; a
  medical hold is said with no link. Screen only, and `createCounterRental` never reads it: the
  life-support gate stays the verified card.

## Amendment 2026-10-08 (second) — rental tickets carry the shop's terms and a "Received by" line

Aaron decided (2026-10-08) that rental tickets print the shop's rental terms and a "Received by"
signature line. This reverses one absence the 2026-08-20 amendment gave the trip slip and the
first 2026-10-08 amendment gave the counter ticket; the reason for that absence is kept by how the
line is built.

- **One column: `shops.rental_terms`**, nullable plain text, at most 1,500 characters
  (`src/features/gear/rental-terms.ts`). It is the shop's own words, set in Settings beside the rental
  prices; an empty box stores `null` and prints nothing, and DiveDay supplies no default text. The
  shop export carries it in `shop.csv`.
- **Both tickets end the same way** (`RentalTicketReceipt`): the trip slip at
  `/shop/[shopSlug]/trips/[id]/prep?diver=<bookingId>` and the counter ticket at
  `/shop/[shopSlug]/gear/rentals/[ticketId]` print the terms when set, then three lines to write
  on: "Received by", a printed name, and a date.
- **It is a receipt for gear, never a waiver.** The signature says the person took these units.
  Nothing on the ticket is DiveDay's wording to agree to; the only conditions are the ones the shop
  wrote. **The one-waiver rule (CR-015) is unchanged**: the signed shop-wide release is still the
  only liability page, and the ticket is not a second one.
- **Still no money on a ticket.** Billing lives on the order; the counter ticket links it on screen
  and hides the link in print.

## Amendment 2026-10-09 — the boat's safety kit lives on the register

Roadmap N-08, approved by Aaron for the project stack. The boat's own emergency equipment is
register units, not a second inventory:

- **Four kinds are safety kit**: `o2_kit` (already a kind) and three new ones, `aed`,
  `first_aid_kit` and `flares` (`SAFETY_KIT_KINDS`, `src/lib/safety/boat-safety.ts`). They follow the
  register's one taxonomy: the enum, `GEAR_KIND_ORDER`, the clock list and the labels.
- **Three new clocks**: `aed_pads` and `aed_battery` (an AED's two printed dates, replaced on their
  own schedules) and `expiry` (the one printed date on flares or a first-aid kit's contents). None
  suggests a date: the date is on the packet. An O2 kit now also runs a tank's `hydro_test` and
  `visual_inspection` for its cylinder.
- **A unit of safety kit may live aboard one boat** (`gear_items.aboard_boat_id`, nullable). Only
  the four kinds carry one, and `editGearItem` clears it for any other kind; a boat id that is
  not one of this shop's live hulls is refused.
- **The pre-departure check reads it**: every clock inside 30 days or past it on the kit aboard a
  departure's boat is one line above the checklist, and an expired clock on any safety kit, aboard
  or ashore, is Today's owner row `boat_safety_expired` in place of the register's own bench row
  for that unit. Informs, never gates, like every other service clock here.

## Amendment 2026-10-10 — a release is a stamp, not a delete

Issue #2258. `gear_reservations.released_at` and `released_by_person_id` (null when the system let
go: a cancelled booking or departure, or a move onto dates the unit is taken for) keep the record
that a unit was held, which a shop needs when a counter-rental customer disputes a no-show charge
(ADR 20260820-every-delete-is-soft). The `gear_reservations_no_overlap` WHERE is now `returned_at
is null and released_at is null`, so a released hold never blocks a new one, and every
open-reservation read carries the same pair (`openGearReservation` in `src/db/gear/gear.ts`). A release
stamp is refused on a unit that left the counter (`gear_reservations_release_never_left`), and a
released hold is not restorable: the unit is held again.

## Amendment 2026-10-16 — a counter tank records its fill, and EANx needs a nitrox card

Issue #2257, Aaron 2026-10-13 (option a). `gear_reservations.fill_o2_percent` (nullable integer)
is the gas a staffer recorded in a counter-rented tank, as oxygen percent: 21 is air, 22 to 40 is
EANx. Every counter tank must say its gas (review of 2026-10-16, F1: a blank gas was the one way
EANx could leave without meeting the card check), so `createCounterRental` refuses a tank with
none (`fill_missing`); the column is null only on other kinds. `fill_recorded_at` and
`fill_recorded_by_person_id` say who recorded it, and the ticket prints "recorded at the counter,
not analyzed". A wrong gas is corrected from the ticket (`correctCounterTankFill`) through the same
rules while the tank is held or out; it is never cleared. The database refuses it on a booking-held row and outside
21 to 40 (`gear_reservations_fill_o2_percent`); `createCounterRental` refuses it on any kind but a
tank, and refuses anything above 21 unless the person holds a nitrox card that passes
`authorizesNitroxFill`, the one predicate every nitrox fill gate shares. That card read runs inside
the transaction that writes the fill. A refusal writes nothing. The new-rental form offers each
tank a menu (not recorded, air, EANx 22 to 40; never a typed decimal, so nothing is rounded into a
different mix), and the counter ticket prints the fill beside the unit.

It is what the staffer said went in the tank, not a fill log and not an analyzer reading: the boat
side's per-booking nitrox request (H-20260730-nitrox-fill-station-procedure) is unchanged, and a fill log (HD-8) is still open.
