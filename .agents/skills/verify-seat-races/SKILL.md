---
name: verify-seat-races
description: Check every order concurrent seat sales, undos, moves and offline roll-call syncs can meet in. Use when changing a lock, or the order of statements, in code that writes bookings or roll-call marks.
---

# Verify seat races

**The promises.** No sale, undo or move puts more people on a boat than it has places; an undo that says "restored" put
the diver back; a removal asks who is aboard the boat the seat is really on; two sales never deadlock.
A phone's offline roll-call tap is stored once or handed back for review, and a "Not back" is never
hidden. A break here puts one diver too many on a boat, or loses one in the water.

**The rail is the exception, and must stay one.** `reclaimReleasedSeat`
(`src/db/boarding/manifests/roll-call-gates.ts`) puts a written-off diver back when the crew count
them after a dive, even on a full boat: an after-dive head count is never refused. It is not in the
model, and never give it a capacity check to satisfy one.

## Does my change touch it?

`pnpm formal` checks a TLA+ **model** of the design: `formal/seat-sales/SeatSales.tla`. The **sync
commit** is the last one that changed `formal/seat-sales/last-read.txt`, when someone last read the
model against the code. This prints what has moved since:

```sh
git diff --stat "$(git log -1 --format=%H -- formal/seat-sales/last-read.txt)" -- \
  src/db/bookings/seat-locks.ts src/db/bookings/bookings \
  src/features/boarding/no-show.ts src/features/boarding/turn-away.ts \
  src/db/boarding/boarding-observations.ts
```

| In the model | In the code |
| --- | --- |
| `Book` | `createBookingRecord` (`src/db/bookings/bookings/seat-write.ts`) |
| `Restore` | `restoreBookingIn` (`bookings/restore.ts`) |
| `Move` | `moveBookingIn` (`bookings/move.ts`) |
| `Cancel`, `Self` | `cancelBookingRow`, `selfCancelBooking` (`bookings/cancel.ts`) |
| `NoShow` | `markBookingNoShow` (`src/features/boarding/no-show.ts`), `turnBookingAway` (`turn-away.ts`) |
| `Here` | `settleBoardingObservations` (`src/db/boarding/boarding-observations.ts`) |
| `read seat`, `ask departure again` | `lockSeat` (`src/db/bookings/seat-locks.ts`) |

Three suites check the **real code**. They need no such reading:

| Suite | Checks |
| --- | --- |
| `src/db/bookings/seat-races.postgres.test.ts` | each seat operation, stopped before every statement while another runs |
| `src/db/boarding/offline-sync-races.postgres.test.ts` | the same for an offline tap, a live tap, a move and a removal |
| `src/db/boarding/offline-sync.model.test.ts` | every order of live taps, saved copies, offline taps and resends, five steps deep |
| `src/db/bookings/party-races.postgres.test.ts` | lead cancel, party move, add a seat, claim, hold sweep and party payment, each stopped before every statement |
| `src/db/money/money-races.postgres.test.ts` | refunds, tips, capped discounts, prepaid dives and checkout starts (pinned in `money-races.test.ts`) |
| `src/db/trips/crew-seat-races.postgres.test.ts` | crew writes and cover swaps, boat swap, reinstating, certificate, capacity and diver limits beside seat sales |
| `src/db/trips/series-races.postgres.test.ts` | a repeating trip's roll beside its bulk edits, stop, deletes, boat and crew writes (pinned in `trips-series-roll.test.ts`, `trips-series-edit.test.ts`) |
| `src/features/money/call-off-refund-races.postgres.test.ts` | a cancel's or call-off's refund beside an undo, a move, a reinstate and the diver's own cancel |
| `src/db/trips/minimum-sweep-races.postgres.test.ts` | the minimum-seats sweep beside a sale, an undo, a move in, a new start and a reinstate |

## Run it

```sh
pnpm formal          # two transactions, then each rule turned off; seconds
pnpm formal --deep   # adds a third transaction; about a minute more, and what CI runs
export DIVEDAY_TEST_POSTGRES_URL=postgres://postgres:postgres@localhost:5432/postgres
pnpm test src/db/bookings/seat-races.postgres.test.ts src/db/boarding/offline-sync-races.postgres.test.ts
pnpm test src/db/bookings/party-races.postgres.test.ts src/db/money/money-races.postgres.test.ts src/db/trips/crew-seat-races.postgres.test.ts src/db/trips/series-races.postgres.test.ts
pnpm test src/db/boarding/offline-sync.model.test.ts
```

`pnpm formal` needs Java and downloads TLC once, checked against a pinned hash. The two Postgres
suites skip without the variable: a skip is not a pass. In a cloud container, start a server with
`pg_ctlcluster 16 main start`.

## Money

`formal/money/Refunds.tla` models one seat's card refund: taps, cash by hand, Stripe's echo and a failed refund.
`pnpm formal` runs it with the seat model. Read a change to `refund-claim.ts`, `seat-refund.ts`, `external.ts`,
`refund-failures.ts` or `owed-cancellation-refunds.ts` against it.

## Read a failure

- **A Postgres suite fails**: the code is wrong. The line names the operation that was stopped, the
  statement it was stopped before, what ran meanwhile, and what broke.
- **`two at once` or `three at once` breaks a promise**: read TLC's states with `/statechart`. For
  each step open the function in the table. If the code can take those steps, it is a real bug: add
  the order to `seat-races.postgres.test.ts`, see it fail, then fix the code. If a step does what the
  code cannot, fix that step in the model and say which line of code rules it out.
- **`without <rule>` breaks nothing**: the model stopped depending on that rule, so it no longer
  proves the rule matters. Fix the model; never delete the rule to pass.

Never weaken a promise to make a run pass, and never make the crew's count refuse someone.

## Change it on purpose

1. A new sale, undo, move or release that writes `bookings.status` or `bookings.trip_id` gets an operation in the model
   and a door in `DOORS` of `seat-races.postgres.test.ts`.
2. A new lock or re-read the code relies on gets a constant in the model and a row in `RULES`
   (`scripts/formal.mjs`, under its model in `MODELS`) naming the promise that breaks without it.
3. Read each function in the table against its steps, then put today's date in
   `last-read.txt` and commit it with the change; that moves the sync commit.
   `/maintain-formal-verification-skill` covers a longer drift.
4. A writer that locks more than one seat locks them in id order (`lockPartySeats`, `lockSeatsInOrder`); one that
   holds a seat never then locks its departure, or the diver `for update`.
5. A new write to `trip_assignments`, `trips.capacity`, `trips.diver_capacity`, `trips.boat_id` or a boat's
   certificate gets a door in `crew-seat-races.postgres.test.ts`; one that reads every date of a run, or writes
   `trip_series` or `trip_series_crew`, takes `lockTripSeries` first and gets a door in `series-races.postgres.test.ts`.

## What a pass does not cover

- The model holds two departures of one place, two divers, and two or three transactions at a time.
  It leaves out divers' places, crew, course ratios, group holds, party bookings and waiting
  dock sightings; the Postgres suites above walk some of them.
- The Postgres suites interrupt one operation with one or a few others, one stop at a time.
- Crew marks, erasure and a changed meeting time are outside the offline suites.
