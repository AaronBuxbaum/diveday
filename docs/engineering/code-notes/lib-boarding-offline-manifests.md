# `src/lib/boarding/offline-manifests.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## OFFLINE_MANIFEST_RECORD_VERSION

Bumped whenever the snapshot shape changes. Each sealed record carries the
version it was written under in plaintext, and that version is the AES-GCM
additional data, so a changed plaintext version fails to decrypt and an older
snapshot is never read back into a type it no longer matches:
`loadOfflineManifest` refuses it.

What a bump does to a record already on a device (the store's migration
policy, `savedCopyForRefresh` and `discardUnreadableRecord` in
`src/features/boarding/offline/storage.ts`):

- **A refresh upgrades it in place.** `saveOfflineManifest` opens the older
  record under its own version, keeps its three unsynced queues (`events`,
  `checklistEvents`, `arrivalEvents`) and its erasure token for the note
  cutoffs, and replaces its snapshot with the fresh payload. The queues only
  ever widen additively (see `OfflineRollCallEvent`), so every version reads
  them; the older snapshot, the medical-alert words and the stale-render guard
  are not carried.
- **A record no version can open** (a corrupt record, a lost key) is replaced
  by the refresh, and when its plaintext `pendingEvents` is above zero the loss
  goes to the `discarded-pending-roll-call` notice, named by the fresh
  payload's shop and trip, and the offline shell shows it.
- **An older record past its expiry** is deleted on read, as an unreadable
  record always was; when it opens under its own version and still holds
  pending events, the notice names them first.

v3 added the carried-forward (`implied`) flag to roll-call records so a diver
who left the boat earlier reads as "not boarded · carried" offline, matching
the live manifest, instead of a fabricated explicit result.

v4 narrows the diver shape from a deny-list to an explicit allow-list. The
bump is doing real work here: age and minor status briefly rode into this
payload (see the note on `divers` below), and only a version change purges
the copies already written to crew devices — they fail to decrypt and are
discarded rather than lingering to their natural 14-day expiry.

v5 makes the trip's capacity, boat capacity, certificate limits, rehearsal and
cancelled flags, and each diver's `participantType` and `bookedAs` required
(H-20260815-no-legacy): a copy saved without them is never read back, so a
missing capacity can no longer read as "not over capacity".

Deliberately **not** bumped for per-person crew results (ADR
20260803-per-person-crew-roll-call). At the time a bump was a purge that
dropped every unsynced roll call on the device; it no longer drops a readable
queue, but it still discards every saved snapshot until the next refresh, so
an additive field does not earn one. `crew[].rollCall` is additive and optional, and
its absence means "nobody has said", so a v4 snapshot saved before crew had
results of their own reads *every* crew member as awaiting and the checkpoint
stays open. The dangerous direction — offline "done" while online says
otherwise — is the one that cannot happen, so the version stands.

Not bumped for *dropping* `crewAttestation` either (ADR
20260804-crew-roll-call-is-per-person). A snapshot written before that change
still carries the field; nothing reads it any more, and an extra property on
a decrypted record is inert. Purging a fortnight of dock copies — and any
unsynced roll call riding on them — to delete a field nobody looks at would
trade a real safety cost for tidiness.

And **not bumped for `crew[].id`** (H-20260814-where-diveday-sit-between), the field that makes
the crew half of a head count recordable with no signal. Same reasoning a
third time, and it is the reasoning that matters most here: the copies this
would purge are precisely the ones a boat is out with, and the queued roll
call it would discard is the record of who came back from a dive. The field
is optional and additive, and its absence fails *closed* — a snapshot saved
before this change has crew with no id, those crew stay unrecordable on that
copy, and the checkpoint stays open there exactly as it does today. A device
that never sees a newer snapshot is no worse off than before; one that does
gains the control. Neither direction can read "done" while online says
otherwise, which is the only direction a bump would be worth paying for.

## crew

Names, roles, each crew member's saved result — and, since H-20260814-where-diveday-sit-between, their
**person id**, which is the subject of a crew roll-call write (ADR
20260803-per-person-crew-roll-call). The dock copy carries it because
it can now record one: a captain offshore with the radio off could
count divers but not crew, and `rollCallCompleteness` needs both
halves, so the after-dive checkpoint — the one where a person may still
be in the water — could not be closed at sea.

H-20260814-where-diveday-sit-between settled the minimisation question this asks and it is
consumed here, not re-opened: while DiveDay is pre-pilot, the fuller
feature beats a tighter posture. Adding one field to this allow-list
deliberately is the allow-list working, not being abandoned — the
*reason* it is an allow-list is that a deny-list once shipped H-20260730-minimum-age-gate-data's
age, minor status and birthdays to every crew phone for a fortnight
with nothing rendering them.

**Optional, and its absence fails closed.** A copy saved before this
change has crew with no id; they stay unrecordable on that copy and the
checkpoint stays open, exactly as it does today. The same is true of
`rollCall` absent, which means nobody had said — so an older snapshot
reads every crew member as awaiting and the checkpoint stays open here
exactly as it does online. Never the reverse: offline reading *closed*
while online says otherwise is a checkpoint that looks finished while
somebody is still down.

## clashDepartures

Other departures whose hours overlap this one that this person is
also rostered on, by title.

**Carried, and this is the copy that needs it most.** The dock copy
is read at the rail with no signal, which is exactly when the deck
cannot ring the office to ask where the divemaster is — so a crew
gap with no reason costs them the one minute that matters. The
payload is a departure title the shop already owns and prints on
its own board, not a fact about a person, so H-20260730-minimum-age-gate-data's argument about
shipping age and birthdays to every crew phone does not reach it.

The one caveat, and it is why this says *titles* rather than
anything else about the other departure: a trip title is free text,
and shops type a client's name into a private charter. So the dock
copy can carry a third party's name to a crew phone for a
fortnight. Accepted over withholding the fact, because the crew who
would read it already see that title on the staffing week.

Optional and additive, so a snapshot written before this parses
unchanged and no `OFFLINE_MANIFEST_RECORD_VERSION` bump is owed —
the same reasoning `note` above records, and a bump purges every
roll call a captain has queued and not synced.

## checkedIn

**The counter's own answer, and the reason the dock copy can take
one at all** (ADR 20260907-the-counter-survives-offline). One
boolean — the same fact the arrival trail states (`seatCheckedIn`)
and the live manifest already shows — with no name and no
timestamp beside it, because a desk row needs neither and this
allow-list exists to keep what a phone holds for a fortnight down
to what somebody reads.

It is emphatically **not** a boarding claim. `rollCall` below is
the only field on this record that says who is on the boat, and
nothing derives one from the other in either direction.

Optional and additive for the usual reason (no
`OFFLINE_MANIFEST_RECORD_VERSION` bump — a bump is a purge of
every roll call a captain has queued and not synced): a copy saved
before this change has no such field, `undefined` reads as "nobody
has checked them in here", and the counter section on that copy
shows an untapped row. Which is the safe direction — an arrival
puts nobody on a boat, and the live counter is the authority the
moment there is signal.

## notHere

**The desk released this seat** (`notHere`) — the
other thing the counter can say about a booking, and the one a
crew with no signal has no other way to learn.

It rides for the reason the whole allow-list is argued from: what
dock-side roll call actually needs. A copy saved at 07:05 and read
at the rail at 07:40 is the only thing on that phone, and without
this field a name the counter wrote off at 07:20 reads on it as a
diver still walking down the dock.

Shown with the "when saved" qualifier every readiness word on that
page wears, because that is exactly what it is: the desk may have
put them back on the list since (`undoBookingNoShow`), and a saved
copy reading as current is the one lie a roll-call surface must
not tell.

**It refuses no boarding, and exactly one thing else**. The crew's tap boards a body
they can see, here as on the
live manifest, and the rail takes the released seat back on sync.
What it does take away is the *desk's* control on the same page:
the counter section renders a released seat with its badge and no
check-in, because `checkInBooking` answers `not_bookable` on a
`no_show` booking the moment the tap lands, and a tap the server
is certain to refuse is not a control. The two halves of that
decision are a crew member's eyes against a desk's record, and
only the desk's own surface defers.

Optional and additive, like `checkedIn` above and for the same
reason (no `OFFLINE_MANIFEST_RECORD_VERSION` bump — a bump is a
purge of every roll call a captain has queued and not synced).
Absent reads as "nobody was written off", which every roster
looked like before the counter could say it.

## medicalWarnings

**The two medical warnings the live roll call shows**, as calendar days in the shop's
zone and nothing else: the
day a physician refused an earlier release this one stands over
(`overriddenRefusal`, H-20261007-after-physician-says-no), and the day of a referral this release
replaced rather than answered (`overriddenReferralAt`). `medicalWarningDays`
(src/lib/waivers/waivers.ts) derives both, for
this copy and the live roll call alike. The words are the
live manifest's own (`manifest.medicalEarlierRefusal`,
`manifest.medicalReferralUnresolved`), resolved by the viewer.

**This is medical information on a crew phone, so it is the least
that carries the warning.** Never the refused record's id, never
the release's own source or date, the guardian or the clearance
record, and never an answer: the whole medical mark stays a staff
screen fact. It rides inside the same encrypted, expiring record
as the emergency contact (the offline store (`src/features/boarding/offline/`)), and a held
seat never carries it (`withholdHeldSeatParticulars` clears the
mark first). Absent when there is no warning, so an ordinary diver
writes no medical field at all.

It rides because the crew at the rail decides with it in view: a
diver a physician once refused, boarded on a later self-declared
release, is the person a divemaster should ask one more question
of before the giant stride — and the dock copy is what they hold.

Optional and additive (no `OFFLINE_MANIFEST_RECORD_VERSION` bump;
a bump purges every roll call a captain has queued and not
synced). A copy saved before it has none and shows no warning,
which is how every copy read before this change.

## OfflineArrivalEvent

One arrival somebody recorded at the counter with no signal — a diver turned
up, or that was taken back (ADR 20260907-the-counter-survives-offline).

**A third sibling array on the envelope**, exactly like
{@link OfflineChecklistEvent} and for the same reason its own note gives:
events already sitting in a captain's IndexedDB were written to the two
shapes that existed then, and a discriminated union over all three would
make every one of them fail to parse the moment the app adds a kind. This
rides the same queue, storage, lock and sync round trip as roll call; it is
simply never merged into roll call's array.

**And that separation is the safety property, not a filing convenience.**
The item this was built for says it in one line: *an arrival is never
promoted to aboard by the queue.* So the separation is structural at every
layer rather than enforced by a check somebody could delete — this type has
no `boarded` in its `status` and no `checkpoint` at all, so there is nothing
here to promote; the sync route dispatches this array to
`checkInBooking`/`undoCheckInBooking`, which write `bookings.status` and
`booking_arrival_events` and cannot reach `roll_call_events`; and the
device's own reader ({@link latestOfflineArrival}) is a different function
from {@link latestOfflineRollCall}, over a different array. A person is
aboard when somebody at the rail says so.

## fetchOfflineManifestIdentity

Server-verified "which shop is this browser signed in as" — never a
client-supplied value, never a slug read off a snapshot this device already
holds. Asks `GET /api/offline-manifests/identity`, which answers
`{ shop: { slug } }` and nothing else (no roster, no names, not even a count
of them — review 20260802, action item 12).

`null` whenever the answer cannot be established: offline, signed out, a
request that failed or timed out, a 200 whose body is the wrong shape. Every
caller treats null as "do nothing", because guessing the tenant is the one
mistake worth more than the work it would unblock — it either deletes the
copy a captain is standing on the dock reading, or submits one shop's roll
call under another shop's session.

It lives in this framework-free module, rather than beside its first caller
in `OfflineManifestView`, because its second caller is the **service
worker** (`flushPendingRollCall`), which is bundled by
`scripts/build-service-worker.mjs` out of a separate tsconfig project and
cannot reach a `"use client"` React component. Two hand-kept copies of a
cross-tenant check is two chances for one of them to accept `undefined` as a
shop.

An explicit `AbortController` rather than `AbortSignal.timeout`, matching
`fetchExportPhotos`: the static helper is absent under jsdom, so using it
would make this return null in every component test and silently disable the
reconcile it guards.

## canRecordOfflineStatus

The real fail-closed authority for offline roll call, independent of the
UI. Mirrors `recordRollCall`'s server-side gate exactly (src/db/boarding/manifests/:
`if (input.status === "boarded" && checkpoint === "departure")`): readiness
blocks boarding only at the "departure" checkpoint. After any numbered dive,
boarding is a pure head count — a diver already aboard is recorded present
regardless of a paperwork state that changed after the boat left.

A missing `checkpoint` argument used to make this the same check at every
checkpoint, always keyed off `snapshot.manifests[0]` (whichever manifest
happens to be first, always "departure" per `rollCallCheckpoints`) — so an
offline board recorded after dive 1 against a not-ready snapshot was
silently refused here even though the UI renders a live "Board" button for
exactly that case (`ready || !isDeparture` in OfflineManifestView). See the
regression test in offline-manifests.test.ts and src/features/boarding/offline/store.test.ts.

The **roster** is read from the checkpoint's own manifest for the same
reason, and `latestOfflineRollCall` below already did (DOM-L4, review
20260802). Reading `manifests[0]` was survivable only because every snapshot
written so far carries one manifest per checkpoint with an identical diver
list; the moment one carries a checkpoint the others don't — a diver seated
after departure, a snapshot assembled from a narrower window — the two
functions would disagree about who is on the boat, and this one would answer
for the wrong checkpoint. Answering from the checkpoint asked about is also
what makes the unknown-checkpoint case fail *closed*: no manifest means no
diver means no boarding, rather than a readiness verdict borrowed from a
checkpoint the caller never named.

## canRecordOfflineCrewStatus

The crew sibling of {@link canRecordOfflineStatus} — a separate function, not
a branch inside it. Crew differ from divers in two ways that are easy to get
wrong once and never notice:

- **No readiness gate at departure.** Crew hold no booking and therefore no
  readiness, so there is nothing to check and nothing to refuse. That mirrors
  `recordCrewRollCall`, which has no readiness gate either.
- **A crew member with no `id` is refused.** A copy saved before H-20260814-where-diveday-sit-between carries
  crew with no person id, so there is no subject to write an event against;
  that crew member stays uncounted on that copy and the checkpoint stays
  open, exactly as it does today. Fail closed, and closed here means the
  checkpoint stays *open* — the dangerous direction is a device calling a
  head count done while somebody is still in the water.

What is identical is the rule that matters most: **`not_boarded` is always
recordable**, at any checkpoint, including one this snapshot carries no
manifest for. After a numbered dive it means *this person did not come back*
— the loudest thing this app can say — and a gap in the saved copy's contents
never makes that less true or gives the deck a reason to stay quiet.

## canRecordOfflineArrival

The counter's sibling of `canRecordOfflineChecklistCheck`, and simpler than
either roll-call gate above: there is no checkpoint, no readiness question
and no direction that has to fail closed.

**Readiness is deliberately not asked here**, unlike
`canRecordOfflineStatus`'s departure branch. That gate exists because
boarding a diver readiness refuses puts an uncleared person on a boat.
Checking someone in puts them at a desk: it closes an arrival queue and
closes nothing else. The server still refuses an offline arrival whose diver
is not ready when the batch lands (`checkInBooking`'s live readiness
re-read) — and readiness is only one of the several answers it can give: the
seat may also have been cancelled, the trip cancelled or completed, the copy
ruled too old, or a newer statement already standing. All of them are
questions a device holding a copy up to a fortnight old cannot answer for
itself, which is the whole reason this gate is the narrow one.

Both statuses are allowed for any seat this copy has heard of. A booking id
nothing here knows is refused outright rather than queuing a claim about
nobody — the same first question every gate on this surface asks.

## RefusedOfflineArrival

**Why the row went back**, for a seat whose newest tap the server refused.

{@link latestOfflineArrival} drops a rejected event and the row settles back
to what stands underneath — correct, and on its own indistinguishable from a
tap the device never registered. A divemaster who checked Diego in at 07:40
with no signal, and finds his row saying "Check in" again at 08:05, reads
that as the tablet losing the tap; they tap again, it is refused again, and
Diego walks to the boat with the desk believing it is a glitch. Every one of
those refusals is a real answer about a real person, and `not_ready` in
particular is a live hold raised **after** the tap — a refund reversing a
payment, a medical flag, a certification that expired overnight — which is
exactly what the counter exists to catch while the diver is still ashore.

So the refusal is kept and shown, and the tap is still refused. Accepting it
and flagging it would render "Checked in" over a live medical hold, which is
the failure this surface is built to prevent.

Returns nothing once the seat has moved on: a later tap that was applied or
is still pending means the staffer has already acted, and a stale refusal
shouting under a settled row is its own kind of lie. `reason` is the raw
code (`not_ready`, `not_bookable`, …) — `src/lib` returns codes, the surface
picks the words.

## local

This reading comes from an event **this device queued**, rather than from
the saved snapshot — i.e. somebody tapped it here.

It is what scopes the retraction (ADR 20260815-offline-can-unsay-a-missing-diver). A retraction
aimed at a
*snapshot* result — a copy up to fourteen days old, which a live write or
another device may have superseded since — is a claim about a statement this
device never saw made; one aimed at this device's own queued statement undoes
the tap the crew member just made, which is the case the control exists for.

The **first** of the two guards on that write, and still load-bearing. The
second is `clientEventId` below: the server now compares the named event
against the newest one standing before applying a retraction (ADR
20260815-an-offline-retraction-names-its-target), which catches the case this
flag cannot — a mark this device queued, synced, and retracts an hour later,
by which time a second device has changed the row. Belt and braces, not one
guard written twice: this one keeps the control honest about *whose*
statement it offers to undo, and a snapshot reading has no id to name anyway.

A carried-forward value inherits it from the departure result it came from,
so undoing a dock no-show is offered exactly where the dock no-show was
recorded here.
