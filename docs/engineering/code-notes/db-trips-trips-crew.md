# `src/db/trips/trips-crew.ts`, `trips-crew-clashes.ts` and `trips-crew-standing.ts`: the long form of their comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## crewClashes

**The clash a departure is standing in right now**: no
proposed move, no panel open.

`setTripCrew` and `changeTripCrew` refuse to *write* this state, so a shop
reaches it through a write that moves the *boat* without reading the roster:

1. **`moveTrip`**: the window shifts, the crew stay, two hulls count on one
   divemaster. Its Move panel warns first.
2. **`updateTripRecord`** (src/db/trips/trips-record.ts): About -> Details writes
   `starts_at`/`ends_at` and replaces `trip_schedule_days` with no crew read.
3. **`reinstateTrip`**: reinstating a called-off departure
   whose crew were rostered elsewhere meanwhile (`trips-crew.test.ts`).

Doors 2 and 3 redirect with a `?notice=` that re-opens About, so this read
speaks on the next paint.

**A read, never a row**: computed from the roster each time, so nothing goes
stale or needs clearing (`.claude/rules/db.md`). **Information, not a gate**:
a move neither refuses a clash nor drops the crew; the owner
assigns crew.

The subject must be `scheduled` too, and **not home yet**: a departure a
buffered hour past its return (`hasReturned`) reports nothing, because a
permanent, unfixable clash on last month's charter is the warning a shop
learns to scroll past. `now` is read through the clock so the frozen e2e
clock reaches it.

## seatStandingCrew

**A repeating trip's standing crew, seated on a date the horizon roll just
made** (`trip_series_crew`, ADR 20260810-open-ended-recurring-trips,
addendum 2026-10-12). Called inside the roll's transaction, on a departure
that has no crew yet.

Nothing about the crew is assumed from the date it was copied from; each
person is asked again of *this* date:

- **Still on the staff.** Somebody who has left the shop is not rostered.
- **Free in these hours.** A person already crewing another departure that
  overlaps this one is left off this date only — the same conflict
  `setTripCrew` refuses, through the same predicate. The date then shows the
  shortfall the staffing week and Today already read, per date.
- **A course session keeps an instructor.** If the people left would give a
  course session no instructor, nobody is seated, exactly as `setTripCrew`
  would refuse that crew; the session's own "no instructor" gap says so.

Ratios are not checked here because no write door checks them: an over-ratio
crew is recorded and surfaced as `over_ratio`, never refused (see this
module's header). Every crew member seated is told, in their next crew digest.

Returns who was seated.

## moveTripCrewMember

**Move one crew member from one departure to another in one step**: off the first and onto the
second, keeping their job aboard,
or neither.

Every guard the two separate taps would ask, in one transaction:
- both departures this shop's, live, and locked `FOR UPDATE` in id order (the
  order `moveBooking` takes), so two moves crossing between the same pair
  never hold one each;
- the person this shop's live staff and on the first crew;
- nobody with per-person roll-call history leaves a departure;
- a course session keeps an instructor on both sides;
- **the crew clash**: the person's other assignments, read under the crew
  schedule's lock (`lockCrewSchedule`), may not overlap the second
  departure's hours. Leaving the first is the point of the move, so it is
  never the clash.

Boarding captures never take the crew schedule's lock, and the evidence lock
is shared, so a roll-call tap or a dock observation never waits on a move.

Each crew hears it as the two taps would say it (a removed and an assigned
notice), both manifests are pushed, and both trails record it. Clashes in
which the person also holds a seat are information, read after the commit by
the caller (`personClashesAfterMove`), never a refusal.
