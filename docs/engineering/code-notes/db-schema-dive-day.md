# `src/db/schema/dive-day.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## rollCallEvents

Append-only safety history: one row per tap, about one subject at one
checkpoint. Absence means the subject is still awaiting roll call; the
newest row per (trip, checkpoint, subject) answers their current state
without rewriting what staff recorded earlier.

**Every read names its subject kind** (`seatMarks()` or `crewMarks()` in
`src/db/boarding/roll-call-subject.ts`): a diver count that picked up a crew row, or
the reverse, would put somebody aboard who is not. The roll-call subject
guard (`scripts/check-roll-call-subject.mjs`) refuses a read that does not.

`roll_call_events_subject` is the shape: a seat row names a booking and no
crew member, a crew row names a crew member and no booking, so neither
subject column is ever optional for the row that needs it. This replaces
the separate `roll_call_crew_events` table, which existed only to keep
`booking_id` NOT NULL; the check keeps that invariant per kind.

`recorded_by_person_id` is who said so. For a crew row it is routinely the
subject too (a divemaster boarding herself), and that is fine: the count
names somebody, not a second witness.

## seq

The order these were written in — **the final tiebreak on every
roll-call read**, and the only column here that records what actually
came first (ADR 20260815-roll-call-order-is-a-property-of-the-data).

Reads used to order by `desc(occurred_at), desc(created_at)` and nothing
else. `occurred_at` ties constantly — the e2e clock is frozen outright,
and an offline batch is applied with the timestamps the device recorded
— and `created_at` is `defaultNow()`, which in Postgres is **transaction
time**: two events applied inside one transaction share it exactly. With
both tied, Postgres returns whatever the heap hands back, which changes
the moment anything moves rows (a `VACUUM` does). The read-back order
that the offline device's own tie-break was pinned against would then
silently stop holding, with every test still green — the same failure
mode as the bug that prompted this, one layer down. Seat and crew share
it, so the two halves of a head count, read minutes apart on one
screen, can never order differently.

`id` cannot stand in for it: `defaultRandom()` is as arbitrary as the
heap, merely arbitrary consistently. `activity_events.seq` is the same
column for the same reason.

**Never serialise it.** The sequence is database-global, not per shop, so
a value reaching a response body, an export file or a client component
would publish a monotonic counter every tenant shares — one shop able to
read another's roll-call volume from two samples. Readers that select the whole row
(`select({ event: rollCallEvents, … })`) reduce it to named fields, and
a `...event` spread would quietly undo that.

## bookingArrivalEvents

**One tap at the counter** — a diver turned up, or that was taken back.
Append-only, one row per tap, and the newest row per booking is the current
answer, exactly like `rollCallEvents` and `preDepartureCheckEvents`.

**This table is the only record of an arrival** (ADR 20261104-arrival-is-a-trail):
`bookings.status` says what the shop decided
about the seat and has no arrival word to mirror it with. A reader asks
`seatCheckedIn` (`src/db/boarding/arrival-provenance.ts`); the only writers are
`checkInBooking` / `undoCheckInBooking` (`src/features/boarding/check-in/store.ts`). A projection
could not answer the three questions an offline queue asks — has this exact
tap already been applied, is the device's copy older than what stands now,
and is the arrival this undo names still the one standing — which is why the
counter needed a trail before it could survive a lost signal.

**Every tap is written, including the ones made with a signal.** A live
check-in that left no row here would read as "nothing has been said" to a
device syncing an hour-old retraction, and the retraction would win. The
`source` column is what tells the two apart afterwards.

Not soft-deletable and not pruned, the same posture as the two tables it
mirrors: an undo is a `cleared` row rather than a delete, and the trail is
evidentiary — it is what a departure log says about who was at the desk and
when. Erasure reaches it through the live join to `people`, not through a
window.

## buddyTeamMembers

Buddy teams: staff group a departure's roster the way it will dive, so roll
call can read "someone is back aboard and someone on their team is not" as a
first-class state instead of a flat list (ADR 20260804-buddy-teams).

One row per **member**, two or more rows per team, sharing a `pair_id` (the
physical name predates the model; every word a human reads says "team"). Not
a team-per-row table with member columns, deliberately: the invariant that
matters is *a booking is in at most one team*, and the unique index on
`booking_id` enforces it at the database, under concurrency — a
columns-per-member shape cannot (a booking can sit in column A of one row and
column B of another and satisfy both column uniques), and it could not hold a
team of four at all.

A member is a seated diver **or** a crew person, exactly one of the two (the
check constraint below). Crew carry no uniqueness rule on purpose: one
divemaster commonly leads several groups on one boat.

The writers live in src/db/boarding/buddy-teams.ts, one per act, each writing every
row it needs in one transaction. Dissolving deletes the membership rows —
`buddy_team_events` below is the append-only record that outlives them.
Teams inform the roll call's attention state and never gate readiness,
admission, capacity, or checkpoint completeness.
