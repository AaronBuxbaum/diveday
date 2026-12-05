# `src/lib/boarding/manifests.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## maxRecordedDiveNumber

The highest dive number any *currently live* recorded roll-call checkpoint
for a trip refers to — 0 when history only ever touched "departure" or
there is no history at all. Used to stop a planned-dive-count edit from
silently orphaning operational history that already happened (CR-006): a
trip cannot be edited down to fewer dives than staff have already recorded
a roll call against.

A `cleared` event is an explicit undo — "the diver returns to awaiting"
(`RollCallState`, this file). Roll-call events are append-only (a clear
inserts a new row, it never replaces the boarded/not_boarded row it
undoes — `recordRollCall`, src/db/boarding/manifests/), so "does history include
a cleared event" is the wrong question; the right one, mirroring
`listLatestRollCallsByCheckpoint`'s own "clear undoes to awaiting" semantics,
is "for this diver at this checkpoint, does their *latest* event still
stand." Without reducing to latest-per-booking-per-checkpoint first, a
crew member's mis-tap-then-clear (wet hands, glare — the exact failure
mode this app's manifest is built to tolerate) would permanently block a
legitimate later correction, e.g. shrinking a weather-cancelled trip's
dive count, even though no diver's *current* roll-call state was ever
actually recorded there (dive-domain-expert review finding).

## notHere

**The desk wrote this diver off and the seat went back on sale**
(`bookings.status === "no_show"`).

They stay on the manifest, and that part was already right: the roster
reads every non-cancelled booking on purpose (`seatHeld`,
src/db/trips/trips-queries.ts), because a diver marked absent is still the
crew's to account for. What they must not do is read as a diver who is
merely late. Until the counter could write this status no such row
existed, so the manifest carried one booking signal — {@link checkedIn} —
and a released seat rendered identically to somebody still on their way.
A crew member at the rail then chases a name the desk settled forty
minutes ago, at the two minutes of the day they can least afford it.

Display and head-count input only, and **never a gate**: nothing on the
boarding path refuses. If the diver walks up after all the crew board
them, and the rail takes the released seat back (`reclaimReleasedSeat`,
src/db/boarding/manifests/) — which is also why this flag goes false on the next
read rather than needing a rule of its own.

Optional, and absent means false: a manifest assembled by hand, or a
snapshot saved before this field, has nobody written off, which is what
every roster looked like before the first writer landed.

## clashes

Other departures this person is also rostered on whose hours overlap this
one — they are printed aboard two hulls (`crewClashes`).

**The manifest is where the consequence lands.** Boat B sails with a sheet
naming somebody who is on boat A, B's crew roll call reads them as
unaccounted for at the departure checkpoint, the row gives no reason, and
B's crew spend the one minute that matters looking for a person who was
never coming — while souls-on-board counts a human who is not aboard.

**It marks, it never gates.** Nothing about crew refuses a departure,
and a safety document that declines to print is the wrong
direction from every angle: the boat sails either way, and the sheet the
coastguard reads is the last thing to withhold.

Plural for the same reason `buddyTeams` is: the hours a departure occupies
can overlap two others. Absent on the ordinary crew member, and absent for
every crew member once the departure is home — `crewClashes` stops
answering then, because a clash nobody can act on is noise on a document
being read for something else.

## BuddyAlert

Buddy teams on the roll call (ADR 20260804-buddy-teams). The state a real
deck watches for is **at least one member back aboard while at least one is
not**. This predicate turns that watch into a first-class, derived attention
state on the manifest — quiet when a team's statuses agree, loud when they
split.

What one member's row should say about their team at one checkpoint — from
**that member's own perspective**, which is why it is not symmetric:

- `separated_dock` — this person is aboard at departure and a teammate has
  no result yet. Ordinary mid-boarding churn, worth a glance, worded and
  toned as a heads-up rather than an alarm.
- `separated_after_dive` — this person came back from a dive and a human has
  **recorded** a teammate as not back aboard. This is the signal a deck
  watches for, and it is the loud one.
- `teammate_ashore` — this person is aboard while a teammate is recorded
  staying ashore. A re-pairing heads-up, including a carried dock absence,
  never an after-dive missing-person alarm.
- `null` — nothing to say. Covers: no divergence (everyone aboard, everyone
  ashore, everyone awaiting), this person not being aboard themselves (their
  *own* row already carries whatever state matters — a teammate's row is
  where the "back without them" fact renders). Someone who never left the
  dock is accounted for on land; their teammate needs a re-pairing prompt,
  never the missing-person alarm.

**An alarm is earned by a recorded fact, never by the absence of one** (ADR
20260827-the-departure-is-two-working-surfaces, decision 4). A teammate
nobody has called yet used to raise `separated_after_dive` too, which meant
the loudest state the manifest has appeared the instant the *first* diver of
a team was counted back — before anyone had said a word about the second.
On a ten-person boat the ordinary opening of every surface-interval count
painted red rows and a pinned "1 buddy team is split", and a crew that sees
that every dive stops reading it, which is exactly the signal being spent.
A crew starts the count believing everyone is back: an uncounted teammate
means "not yet", and only a human saying "did not come back"
(`isNotBackAboard`) is a split.

**One recorded missing teammate is enough.** The reading stays fail-closed
in the direction that matters: a team of four with three back and one
recorded missing is exactly as loud as a pair, because the boat's next move
is identical. A team with no teammates left aboard (everyone else's seat was
cancelled) has nothing to diverge from and stays quiet.

Codes, not sentences: the UI resolves the words through
`src/i18n/buddy-labels.ts`, same rule as every other status in the app.

A buddy alert **informs and never acts**: it does not block boarding, does
not touch `rollCallCompleteness`, does not message anyone, and plays no
part in readiness, admission, or capacity. The roll-call events stay the
only record of who is aboard. The offline copy displays saved teams but
never computes this — a snapshot cannot know who came back
(src/lib/boarding/offline-manifests.ts).

## CrewIncompleteReason

Why a checkpoint is not closed yet. Codes, not sentences — the UI picks the
words from each locale's staff bundle.

- `no_divers` — nothing to count; an empty roster never reads complete.
- `divers_not_back_aboard` — a human recorded at least one diver as not back
  aboard after a dive. Ranked above `divers_awaiting` for the same reason
  `listRollCallGaps` ranks `missing_diver` above `after_dive_uncounted`: a
  stated "they didn't come back" outranks a clerical gap on the same boat.
- `divers_awaiting` — at least one booked diver has no result here.
- `crew_not_back_aboard` — a human recorded a *named* crew member as not back
  aboard after a dive. The loudest thing on this list: it is a stated
  emergency about the people most reliably in the water, so it outranks
  every other crew reason.
- `crew_none_assigned` — the trip names nobody. An empty crew list is a
  scheduling gap, never evidence that nobody else was aboard, so it holds the
  checkpoint open exactly as an uncalled crew member does. The way out is to
  put the people who sailed on the trip, which is what the manifest's "Add
  crew to trip" button is for.
- `crew_none_aboard` — the trip names crew, every one of them has a result,
  and every one of those results is *ashore*. Nobody rostered is on the boat.
  A departure with divers in the water had somebody running it, so this is
  stronger evidence of an unrostered body aboard than an empty crew list is —
  and the empty list already holds the checkpoint open on exactly that
  reasoning (dive-domain review 20260804). Ranked below the two "somebody is
  missing" reasons and above `crew_awaiting`: it is a stated, complete set of
  results that together say something impossible, not a clerical gap.
- `crew_awaiting` — the trip names crew, and at least one of them has no
  result of their own at this checkpoint.

## isTurnedAwayOffBoat

**The desk turned this seat away and nobody at the boat has spoken for it
since**: the one predicate every head count reads, so the
manifest, the checkpoint warning, the departure log, Today and the dock copy
cannot disagree about it again.

Such a seat is **off the boat**, not awaiting. The desk stood in front of
this diver and refused them (H-20261015-who-may-turn-someone), which is a statement about a body, and
the seat went back on sale. Counting it as awaiting left a roll call that
could never reach zero ("10 of 10 aboard · Awaiting 1"), and a count that
never closes is one a captain learns to ignore.

A plain "Not here" (`notHere` alone) is not this: nobody saw that diver, so
the boat still has to say where they are, and it stays awaiting
(`summary.notHere`). And any result recorded at the boat wins over the desk,
in either direction: boarded (the rail takes the seat back,
`reclaimReleasedSeat`) or not boarded (after a dive that is a missing
person, and the alarm must stand).

`rollCall` is this checkpoint's result; absence is the only thing that
lets the desk's statement stand.

## rollCallCompleteness

The single definition of "this checkpoint is closed", shared by the live
manifest and the offline copy. It used to be written twice, inline, at the UI
layer (`manifest/page.tsx` and `OfflineManifestView.tsx`), as
`totalDivers > 0 && awaiting === 0` — divers only. Crew are the people most
reliably in the water and were not part of it, so a boat could read "roll call
complete" with a divemaster still down.

Rules, in order:

1. Divers first: an empty roster is never complete, and every booked diver
   must be *accounted for* at this checkpoint — which is not the same as
   "has a result". A diver a human recorded as not back aboard after a dive
   has a result and is precisely the person who is missing, so `awaiting`
   alone can never be the diver half of this (`isNotBackAboard` above;
   DOM-H3). That is why this takes both counts rather than one `awaiting`:
   the *closing* rule is `unaccountedFor === 0`, and the split only decides
   which reason to name.
2. Then crew, which is now **one source**: every crew member the trip names
   must be accounted for individually (ADR 20260803-per-person-crew-roll-call,
   ADR 20260804-crew-roll-call-is-per-person). The typed "how many crew are
   aboard" attestation that used to be the other half is gone — it named
   nobody, so it could never tell the boat that the third body was the
   deckhand rather than the divemaster who has not surfaced, and the crew
   tapping through named results had to re-state the same fact as a number
   before a checkpoint would close. What it could catch that the named list
   cannot — a hand nobody rostered — it caught by asking for a number, and
   the honest fix for an unrostered hand is to roster them.

**A crew nobody is aboard from does not auto-complete either.** Two shapes of
that, and both hold the checkpoint open. A trip with no crew assigned is a
scheduling gap (the app already nags about it as a coverage gap), not
evidence that nobody else was aboard — `crew_none_assigned`. And a trip whose
whole rostered crew is recorded *ashore* has a complete set of results that
together say the boat sailed with nobody running it — `crew_none_aboard`.
Treating either as satisfied hands back exactly the silent pass this whole
check exists to remove, on precisely the trips whose crew data is worst. The
closing rule is therefore "at least one rostered body aboard, and everybody
rostered accounted for", not "everybody rostered accounted for".

**The crew input is required, and it is the crew list itself.** The crew
fields used to be optional counts defaulting to `0`, which made the one
function that decides whether everyone is out of the water *fail open by
construction*: a caller that forgot the per-person figures got
`complete: true` with nobody named, and the compiler said nothing (review
20260803, D7). Taking the list also removes the caller's ability to disagree
with `crewRollCallCounts` about what it means.
