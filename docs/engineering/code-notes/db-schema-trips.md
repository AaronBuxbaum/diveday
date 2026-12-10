# `src/db/schema/trips.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## cancelledAt

When the shop called this departure off. Null while it is scheduled, and
null for every trip cancelled before this column existed — no backfill,
because those genuinely have no recorded time and inventing one would be
worse than admitting there isn't one.

A fact about the departure, deliberately not a state about money. The
owed-refund queue is derivable on purpose — a seat still holding a capture
on a cancelled trip — so that a staffer handing back cash by hand never
leaves a stored flag to reconcile with Stripe. This column adds no such
flag; it answers "when did we cancel this?", which the schema previously
threw away entirely, and which the departure log and the blow-out story
both want independently.

It also makes the owed-refund staleness bound mean what its name says.
That bound used to compare against `booking_payments.updated_at`, which
for these rows is when the diver *paid* — so a Saturday charter everyone
paid for weeks ago was instantly past the bound, while a walk-in who paid
cash on Friday morning for a Friday-evening dive that blew out stayed
hidden until Saturday. The freshest, most-likely-to-be-asked-about money
was the last to show. Stamped by `setTripStatus`, which is the one seam
every cancellation goes through.

## selfGuided

**This departure is meant to run without an in-water guide, and the shop
says so.**

The shop's divemaster target (`src/lib/crew-and-boats/divemaster-ratio.ts`) applies to
every dive it runs and binds nothing — but the Today queue's
`uncrewed_departure` row is warning-toned and sits near the top, and a
shop whose ordinary product *is* self-guided buddy-pair charters had no
way to say so. It would have seen that row on every departure, forever,
with no way to silence it short of rostering a divemaster it did not
want — which is the habituation the ratio's own ADR
(20260820-shop-divemaster-ratio) was written to avoid, arriving as "staff
learn to skip this row" rather than as a refusal. The cost lands on the
row's credibility for the case it exists to catch: an instructor pulled
off a fully-booked DSD trip at the last minute.

Per departure rather than per shop, deliberately. A shop-wide switch
would silence the row for the fully-booked course session too, and the
shape of this fact is genuinely per-sailing: the same shop runs a guided
reef charter on Saturday and an unguided shore dive on Sunday.

**It reaches the shop's own advisory target and nothing else.** Agency
training ratios (`src/lib/training/course-ratios.ts`) are safety caps that really
do refuse a seat, and no shop may switch one off by ticking a box: a
course session short of its instructor still raises `instructor_missing`
with this set. Readiness, admission and capacity are all untouched.

## revision

**How many times this departure has materially changed**, published as
RFC 5545 `SEQUENCE` by both calendar surfaces — the diver's one-off
`.ics` (`src/app/s/[shopSlug]/trips/[id]/calendar/route.ts`) and the
staff subscription feed (`src/features/crew-and-boats/calendar-sync`), through
`src/features/trips/trip-calendar.ts`.

**Exactly two edits bump it**: a change to `starts_at`, and a change to
the list of dive sites the day visits (`src/lib/trips/trip-revision.ts` holds
that rule, with no database in it). The `trips_revision_follows_the_clock` trigger bumps it on
every update that changes `starts_at`; `editTrip` and `applyDetailsToFutureSeries` bump it by hand
for a changed site list, and the trigger assigns from the old row, so one save is one bump.

**Nothing else does**, and the omissions are the point. A conditions
note, a status flip, a title, a price and a capacity all leave it where
it is: a calendar client re-alerts a diver's phone on a `SEQUENCE` it
has not seen, and a crew member typing "vis is 40ft today" at the rail
must not buzz the whole boat. A counter that moved for a note and stayed
flat for a two-hour time change would be worse than no counter at all.

A duplicated departure is a new row and starts at 0; so does every
instance a series roll materializes.

## tripSightings

**What a crew actually saw at a site, tallied** — the living reef.

`dive_site_creatures` is the shop's standing claim about a reef, and
`executed_dives.observed_species_slug` is one species one crew member wrote
on one dive's record. This is the third thing and the one a diver deciding on
a Saturday can read: the running tally the crew builds by tapping a chip at
the rail, per departure and per site, which adds up over a month into "eagle
ray on 3 of the last 11 dives here".

**A row is a count, not an event.** One live row per (trip, site, species):
the first tap inserts it at 1, every later tap on the same chip increments
it. Two turtles on one dive is a fact about that dive; a hundred rows saying
"turtle" would be a fact about a thumb. That also makes the write idempotent
enough to survive a double-tap on a wet screen without inventing a school.

**The site is required and its name is snapshotted.** The public read is per
site — "seen here this month" — so a sighting with no site has no reader, and
the crew's group only appears once the dive has one. The name is copied at
record time so a shop that renames or deletes a site later still has a legible
log; the id is what the monthly read groups by.

**It informs and gates nothing.** Nothing in `src/lib/boarding/readiness/` or
`src/lib/bookings/trip-admission.ts` reads this table, it sits nowhere near the roll
call's commit path or the manifest's head count, and a shop that never taps a
chip has a product that looks exactly as it did.
