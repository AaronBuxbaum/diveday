# `src/features/reports/reporting/year.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## getShopYear

**The shop's year** (ADR 20260908-one-hand, decision 6, lever T) — one read
over the departures that sailed and the divers who boarded them, in the
shop's own zone.

It is the month report's opposite in one respect and its twin in every
other: no money crosses this boundary at all. The year page draws from it,
the printed card draws from it, and with the shop's yes DiveDay's homepage
draws from it — two of the three leave the shop, so the figure a shop would
least like a stranger to read is not carried here rather than carried and
hidden downstream. `getMonthlyReport` in store.ts keeps the money and is untouched.

Separate grouped queries rather than one wide join, for the reason
`getMonthlyReport` states: a bookings count and a seats sum in one grouped
select double-count across the join's fan-out.

"Sailed" is the same hour of grace every other departure check allows —
`startsAt <= now - DEPARTURE_BUFFER_MS`, applied as the constant rather than
through `hasSailed` because the comparison happens in Postgres, so what
crosses is the offset and not the predicate (the same call
`find-my-booking.ts` makes).
