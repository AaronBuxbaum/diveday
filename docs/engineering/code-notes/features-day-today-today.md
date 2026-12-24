# `src/features/day/today/today.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## SpineDeparture

**The day spine** — ADR 20260827-clearwater-surface-language, decision 4.

The shop home stopped being two views over one queue and became one
chronological spine: today's departures as stations in clock order, each
carrying the work that hangs off it, and everything bound to no boat pooled
under one desk group.

Everything below is a **re-filing, never a re-detection**. `getTodayWork`
(`src/features/day/today/today-reader.ts`) is still the one reader and `KIND_SEVERITY` is still the
one severity ranking; this decides only *where* each
row already produced renders. A `TodayAction` that names a `departure.tripId`
files under that trip's station; one that names none files under the desk.
A new query, a new blocker rule or a second urgency computation here would
be the failure this shape exists to prevent — two answers about one boat.

The shapes are structural rather than imported from `src/features/day/today/today-reader.ts` for
the reason the close-out's own inputs are: `src/lib` never imports `src/db`
(`pnpm check:repo architecture`). The shop home hands this an actual
`DepartureSummary[]`, so dropping or retyping a field upstream still fails
to compile at that call site.

## assembleDaySpine

Files today's ranked queue onto today's departures.

`today` is the shop-day's own `getTodayWork`; `tomorrow` is the second,
equally bounded call for the next shop-day, whose *departures* become the
Tomorrow disclosure's body. Rows are drawn from `today.actions` for both —
the horizon is one queue and a job is counted exactly once, wherever its boat
happens to sail.

**A boat that is out but no longer a station still speaks at the desk.**
Stations come from a forward-looking reader, so a departure that left more
than an hour ago, or a multi-day course past its first morning, has none. A
row about one of those (`today.outTripIds`) files under the desk, where it
still names its own boat, rather than into the week's count behind a link:
a boat on the water with a question about who is aboard is today's work
(dive-domain-expert review of H-20260916-may-one-hull-carry).

Stations arrive in clock order, and nothing re-orders them: the crew-first
ordering the departure board used is deliberately gone,
because a spine that puts 1:00 PM above 7:00 AM for one reader is no longer
a clock.

## spineIsQuiet

**The whole page is empty at once** (principles.md's whole-page-empty rule):
no boat on the spine, nothing waiting anywhere on it, and no presence-derived
desk row standing in for work the queue cannot see. The home then collapses
to a heading, one sentence and the one act available, rather than rendering a
spine of empty groups.

`deskPresenceRow` is the honesty clause, and it is the whole reason this is a
function rather than a `spineJobCount(spine) === 0` at the call site: the
desk group can carry a row that is *not* a queue job — the payments row a
shop sees while it cannot take money online (ADR 20260827-first-light,
decision 6) — and "nothing is waiting on you" said over one is a lie the
reader can see on the same screen.

`dayDepartures` is the other honesty clause, and it is why the spine's own
station count is not the whole answer. The spine's stations come from a
forward-looking reader — a boat is gone from it an hour after it leaves — so
an evening whose only departure is already home has an empty `stations` and
a page that is anything but quiet: the station settles, the leftovers stand,
and the day is waiting to be closed (ADR
20260827-clearwater-surface-language, decision 4). Pass
`assembleEveningClose(...).stations.length`, which is the whole shop day.

`firstRun` is the third, and it is the one clause that is about a *different*
composition rather than about honesty. A shop that has never had a board is
not having a quiet day — it is having its first morning, and the setup ledger
leads its spine (ADR 20260827-first-light, decision 6). The two compositions
are exclusive **by rule**, and the rule lives here rather than in an `&&` at
the call site so that nothing downstream can compose them by forgetting: a
page that collapsed to "a quiet day at the dock" would be answering a
question the owner never asked, over the three steps that are the whole
screen.

## todaysBoatsAreClear

Has the day earned its morning all-clear line (principles.md §3)?

Restated in spine terms: no danger or warning row on any of today's stations
or in the desk group, **and nobody blocked on any of today's boats**. The
second clause is the role lens's honesty clause: a captain's lens withholds the desk's waiver
row, and "Today's boats are
all clear" under a card saying "1 blocked" was the screen contradicting
itself. A blocked diver is a fact about the boat, whoever's job the fix is.
Tomorrow's and the week's jobs may remain — the line is about *today's
boats*.

Two conditions ride with it. A day with **no departures** never earns it:
"today's boats are all clear" over an empty dock is a compliment about
nothing. And a queue with **no work left anywhere** does not either — that
is the other good-news moment, the queue's own "Nothing is waiting on you",
and the two have never both rendered at once.

`blocked` is the figure the day's sentence says ("1 person blocked"), which
also counts a diver blocked aboard a boat that is out past its station.

## NeedsYouReading

**What Needs you holds, read once for every role**.

The page's sentence ("2 things need you before the 6:30 PM leaves the
dock"), the list's own count ("Needs you · 2 things") and the all-clear line
used to be three derivations: the sentence counted warning and danger rows
on the next boat across the whole shop, the list counted what the reader's
lens led with, and the line ignored who was blocked. On a captain's Today
that read "Nothing needs you before the 6:30 PM" over "Needs you · 2
things" for that boat, and "all clear" under "1 person blocked". Now all
three are this one reading, so they cannot disagree:

- `lead` is the list the reader works; `folded` is the one line a crew
  reader can open for the desk's rows (null when nothing folds).
- `count` is the list's own number: the lead rows, the drafts, and the
  payments row when it is not folded.
- `next` is the next boat that has not sailed, and `dueBeforeNext` is how
  many of the lead rows are about it, or about any boat leaving at the same
  minute — the sentence's number. Once every
  boat is away the sentence says `count`.
- `boatsClear` is {@link todaysBoatsAreClear}.

## FactOfScale

**One fact of scale, on the day it is true** — ADR
20260904-reef-all-the-way-down, decision 2, Budget rule 3.

The narrower thing the standing good-news line was declined for being
(still declined): not a line that is present always, but a fact
that is true once and then never again this season. Rule 3 bounds it to a
count of divers or boats — never money, a comparison, a streak or a rank —
and it renders **nothing** on every other day, which is most of them.

The season's first boat outranks its hundredth diver when a day is both:
one of them happens once a season and the other happens five times.

The hundredth diver is the seat that *crosses* the hundred, in boarding
order, so a day that crosses two hundreds says the first of them and never
the second. That is the same restraint the coral budget puts on every other
moment: one, or none.

**Divers, not seats**, which is what issue #1373 asks for and what the
sentence means: a regular who dives every Saturday is one diver of the
season, not thirty. Only a person nobody has seen this season moves the
count, and only once, however many of today's boats they are on.
