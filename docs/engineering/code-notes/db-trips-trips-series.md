# `src/db/trips/trips-series.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## InstanceTemplate

Recurring series: a `trip_series` row plus one fully-formed, independent trip
per occurrence (ADR 20260719-recurring-trip-series, amended by
20260810-open-ended-recurring-trips).

The whole point is that instances are independent after creation — staff edit,
move, cancel, or delete any single date without touching its siblings. The
series-wide operations here (`applyDetailsToFutureSeries`,
`cancelFutureSeriesTrips`, `rollSeriesForward`) are therefore deliberate
fan-outs over the instance set, never a shared row every instance reads
through.

What changed in the amendment is the *end* of a series, not its spine. A
series no longer counts out a fixed batch of dates: it carries a cadence and
an optional last date, and instances are materialized into a rolling window
`SERIES_HORIZON_DAYS` wide. `rollSeriesForward` is the one function that
fills that window, and it is idempotent by construction — it proposes the
cadence's dates and creates only the ones that have neither an instance nor a
skip. That is what lets a nightly cron, a staff button, and series creation
itself all be the same call.

## rollAllSeriesForward

Roll every still-running series in every shop forward — the nightly pass
behind `/api/cron/trip-series`.

Candidates are the series that have not ended: `ends_on` is null (the
open-ended run) or still ahead of us. The date comparison is a deliberately
loose pre-filter — `ends_on` is a shop-local date and the cutoff here is a
UTC one, so a shop up to a day either side of the line is still considered
and `materializeWindow` makes the exact call in the shop's own zone.

**Least-recently-rolled first, and bounded.** Ordering by creation date —
what this did first — would put every series created after a burst behind
that burst *every night*: one shop with a thousand runs would permanently
starve a shop that started later, and the starved shop sees only its board
quietly failing to advance four months out. Ordering by `last_rolled_at`
(never-rolled first) makes the queue a round robin, so a pass that hits the
cap defers work by one night rather than forever. The stamp is written on
every attempt, success or failure, for exactly that reason.

A run left over is *reported*, never silently dropped: `deferred` is the
count the cron logs.

One transaction per series, so a series whose course was archived (or whose
instances were all deleted) is reported as a failure and the rest still roll.

## editSeriesCadence

Change a running series' cadence: which weekdays, how many weeks apart, and
when (or whether) it ends.

**Widening is free; narrowing is never destructive.** Adding a weekday or
pushing the end date out just saves and rolls the horizon, and the new dates
appear. Dropping a weekday or pulling the end date in saves the cadence and
*reports* how many upcoming dates no longer fit — it cancels nothing. Those
are real trips with real divers on them, and a cadence edit that quietly
emptied a fortnight of the board would be a bulk cancellation nobody asked
for. The surface offers them as a separate, counted step
(`cancelOffCadenceSeriesTrips`).

The anchor date never moves. It is the cadence's *phase*, not its start: an
every-other-week run that re-anchored on the day somebody edited it would
silently swap which fortnight it sails in.

Returns null when the series is unknown to the shop or the cadence is
unusable — an empty weekday set would leave a run that generates nothing while
still claiming to repeat.

## cancelFutureSeriesTrips

Cancel every still-scheduled, not-yet-departed instance of a series in one
action — the series-wide counterpart to calling a single date off.

**Every date goes through the blow-out cascade** (`callDayBlowout`, ADR
20260804-blowout-cascade), the same path the day weather call takes: each
date is cancelled, its booked divers are each sent one message saying the
run has stopped (cause `run_ended`, never the weather), their card captures
go back by themselves and anything that cannot is owed on Today
(ADR 20260813-shop-cancellation-refunds-itself), its crew hear at once, and
staff get a cascade record per date to work. Before 2026-10-12 this only
flipped the status: the dates kept their bookings and their money, and
nobody but the crew was told. Every date refunds in full, never under its
own cancellation window (H-20261013-cancelling-a-run-refunds).

Every date is set up before any message is written, so nobody is offered
another date of the run being cancelled. Past and already-cancelled dates
are left untouched (history is never rewritten).

**Also stops the series repeating**, first: otherwise a nightly roll would
re-fill the horizon staff had just cleared, and "cancel every upcoming date"
would be a button that undoes itself by morning. Staff turn the run back on
from the same panel.

Returns null when the series is not this shop's.
