# `src/features/day/today/closeout.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## CLOSEOUT_STATUS_RANK

**The day's closing state — the evening half of the shop home's spine.**

Today owns the morning ("can the boats sail, who needs me before they do?");
this module answers the closing question: did every boat come home counted?

It had a page of its own until 2026-08-28. It does not any more (H-20260827-close-out-remain-own; ADR
20260827-clearwater-surface-language, decision 4): the evening is a *state*
the home's spine settles into station by station —
{@link assembleEveningClose} is the join that turns these facts into
stations.

It is an *assembly*, never a second detector. Every fact here is composed
from the outputs the source-of-truth modules already produce — the roll-call
gaps `src/features/boarding/roll-call-gaps.ts`'s `listRollCallGaps` chases. Re-deriving that rule
here is the failure mode this docblock exists to forbid: an evening that
counts a head count differently than the queue that chases it would let the
two disagree about whether a person is accounted for.

There is no act of closing the day any more. The evening is a
reading of what already happened — every boat home, who counted it, what the
day took in — and nothing to press. A "Close the day" button used to record
who closed it and what was still open; nothing ever read that record, and
the leftovers it listed were the Needs-you rows standing directly above it.

This is the framework-free half: `src/features/day/today/closeout-reader.ts` gathers the facts.
Words come from `src/i18n/closeout-labels.ts`; this file returns codes.

## countStillBeingTaken

**Whether an open after-dive count is a count still being taken** (item 1b, dive-domain review of
56ba7c1). Every check
must pass; any doubt reads the gap loud, which is the safe direction.

1. The gap is an unfinished count, and no gap on the trip, diver or crew,
   records a person not back aboard.
2. Not a past day's record: a record never softens.
3. She has sailed (`hasSailed`; the first hour reads loud, harmlessly) and
   is **not yet due back**: `now < endsAt`, never the late-arrival hour,
   because the stale-count alert reaches shore from `endsAt` on.
4. No live `home` tap from the crew.
5. The whole trip lies within the shop day `now` is on. A multi-day trip
   never softens: which day holds the open dive is not known here, and a
   count left open overnight is not in progress.
6. **Every** gap on the trip, diver and crew, is an unfinished count at
   the latest checkpoint any result was recorded at, and no later dive is
   logged: an earlier dive's count left open while the boat moved on is how
   a diver or a guide is left at the first site, whichever half it is and
   whichever gap headlines (re-review B1).
7. Somebody marked somebody at that checkpoint within the last
   `OPEN_COUNT_QUIET_MS`: a count left half done is not in progress.
A missing mark time, or one later than `now`, reads loud.

## allHome

The evening's earned moment: the day is closing and every head count
closed clean. Condition-derived and self-expiring, like every other row of
the ADR's coral table — never stored, never decorative. A day that sent
nobody out has nothing to celebrate, so `out` must be positive.

**Every station's status has to be `all_home`, not merely `out === back`.**
A dock count that was never closed leaves `back` equal to `sailed` by
arithmetic — the gap is about who got *on* the boat, so it subtracts
nothing — and a sentence saying "10 out, 10 back" over a boat nobody
counted is a claim the shop's own records do not support. The moment is
rare on purpose; spending it on an unverified day is worse than not
spending it.

**And every station's assigned crew has to be accounted for**. `status` comes from
`listRollCallGaps`, whose crew population is
only crew who *already have a result* — so a shop that has never tapped a
crew roll call could never raise a crew gap, and this line said every boat
was home while the same boat's manifest said `crew_awaiting`. The fix
narrows the moment rather than the gap reader: tightening
`listRollCallGaps` would raise a danger-toned `crew_uncounted` row on every
departure of every shop that has not adopted crew roll call, which is the
saturation failure DOM-H3's split exists to avoid. So the gaps stay as they
are, and the *celebration* asks {@link crewIsAccountedFor} — the manifest's
own predicate — before it spends the accent.

## dayTakings

**What today made** — the day's takings, as the evening reads them.

The figure and the tips beside it, or `null` when the day has no money in
it at all. Null is the common answer and the important one: a shop that
takes cash at the counter would otherwise meet a line reading zero every
night of its life, which is the wallpaper DOM-H3 warns about — a reading
nobody reads, in the one place the day's real work is being finished. The
same restraint `partnerReferredSeats` and `monthHasActivity` already
practise (both in `src/features/reports/reporting/rules.ts`): nothing to say, so nothing is said.

**Tips stay beside revenue, never inside it.** `MonthlyReportInput.tipsCents`
carries the reason — a tip is 100% the shop's, charged on its own Stripe
session, and outside the booking payment gate — and the rule that matters
more than either reading is that the day, the month and the year tell one
story. Folding tips in here would make tonight's figure disagree with the
same day inside `/reports`.

It is an assembly over `summarizeMonth`, never a second derivation: the
caller hands it the output of `getMonthlyReport` over the shop's own day
(`shopDayBounds`), which is the month's query with narrower bounds. See
issue #1930, and ADR 20260919-one-idea's decision I · Tide — "money is what
the day made".
