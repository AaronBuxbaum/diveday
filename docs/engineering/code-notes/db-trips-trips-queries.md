# `src/db/trips/trips-queries.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## seatHeld

**A booking that still holds a seat**, as a SQL predicate.

The boundary is `seatIsHeld` in `src/lib/boarding/no-show.ts`, where it is argued
and why it moved is written down: only `booked` holds a seat, and a diver
the desk has seen holds the same `booked` seat. This is the
one place it is spelled as a `where` clause, so no capacity count has to
write `ne(bookings.status, "cancelled")` again.

**Only the seat *counts* take it** — the booking transaction, the restore,
the walk-in picker, the departure's own record and its capacity floor, the
wait-list join, the public dive-site page's departures, and the
schedule/board join below. The roster, the manifest, the gear register and
the buddy builder still reach for every booking that is not cancelled, and
must: a diver marked absent stays on the manifest, which is what the crew
needs to see.

**The counts that deliberately stay looser**, each counting a released seat
as still held. None can oversell — every one of them counts *more* seats
than `createBookingRecord` will — and each is conservative in the direction
its own question needs (after the public dive-site page was found telling a stranger a released
seat's boat was full):

- `getStaffingView` (`./staffing.ts`) and `tripRatioGapNeedsInstructor`
  (`./crew-requests.ts`) size crew against the count. A diver the desk wrote
  off can still be boarded at the rail (`reclaimReleasedSeat`,
  `./manifests.ts`), so the ratio has to already cover them; under-crewing a
  course is the one error here that reaches the water.
- `listDeparturesAwaitingMinimumDecision` and `listMinimumNotMetRecipients`
  (`./trips-minimum.ts`) decide whether a boat runs and who hears that it did
  not. Cancelling a departure is not reversible for the divers on it, so the
  sweep counts the fuller number and tells everyone who ever held a seat.
- `blowoutCandidates` (`./blowouts.ts`) gates which boats a weather cascade
  may offer. Withholding a seat that turns out to exist costs a rescue
  offer; offering one that does not exist costs the diver a second refusal
  on the day their trip was already cancelled.

## heldSeatCounts

**Every seat held on a departure, and the divers among them** — the two
numbers the two limits are measured against (ADR 20261007-participant-types).

`seatHeld`, the same predicate the schedule counts with, so a seat released
at the counter is free under both limits at once. One query, one snapshot:
reading the two counts separately would let a concurrent write land between
them on a reader that is not holding the trip-row lock. Every seat-granting
caller holds it (`createBookingRecord`, `restoreBooking`,
`setBookingParticipantType`, `undoBookingNoShow`, `setTripParticipantTerms`),
which is what makes the answer a gate rather than advice. The ones that add
someone aboard (`createBookingRecord`, `restoreBooking`, `undoBookingNoShow`,
`askForDeparture`) measure the boat against `sellableCapacity`.

**And a released seat with an open boarding observation**: the
desk saw that diver at the dock, the observation is recorded and waiting for
its seat (`src/db/boarding/boarding-observations.ts`), and until it is applied or
dismissed the freed seat is theirs, not the next buyer's. Counted here, the
one occupancy read every gate shares, so a sale, a move, a restore and the
observation's own allocation all see the same number.
