# `src/features/boarding/offline/`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## OFFLINE_MANIFEST_PENDING_GRACE_MS

The hard ceiling on the pending-event exception below: how long past a
record's own `expiresAt` it may be kept readable *because* it still holds an
unsynced roll-call event. Past this it is deleted regardless of what is
queued on it, and the loss is written to the discard notice this module
keeps (see {@link readDiscardedOfflineRecords}) instead of vanishing.

**Why there has to be one at all**. The
exception was bounded by prose rather than by arithmetic: a foreign shop's
record survives "until the original shop's own session next runs a purge pass
and finds it resolved". That moment is not guaranteed to arrive. A pending
event can only reconcile under the shop that recorded it, so if that shop's
staff never sign into this tablet again — a freelance captain who moves on, a
boat sold, a tablet reassigned — the record is retained forever, past both its
14-day and its 7-day window. `/offline-manifest` has no auth gate by design
(the shell must open with the radio off), so "forever" means anyone holding
the tablet can read that shop's diver names, emergency contacts and
readiness/medical blockers, with no session, indefinitely. An unbounded
exception to a retention rule is not a retention rule.

**Why 28 days.** Twice {@link OFFLINE_MANIFEST_MAX_RETENTION_MS}, the longest
a copy of a roster is ever meant to live on a device, expressed as that
constant rather than as a fresh number so shortening the retention window
shortens this with it. Bracketed on both sides:

- *Long enough that a real trip's events always get their chance.* A record
  only reaches this ceiling after it has already expired, which is at most 7
  days after the boat came home (`OFFLINE_MANIFEST_POST_TRIP_RETENTION_MS`).
  Four further weeks of any signal, any sign-in by the shop that recorded it,
  any push the worker wakes on, is longer than a liveaboard charter, a crew
  rotation, or a tablet away for repair. Nothing plausible about a dive
  operation makes 35 days from the trip ending "too soon to have tried".
- *Short enough that "indefinitely" stops being true.* The worst case is
  `savedAt + 14 + 28` = 42 days, and measured from the trip itself
  `endsAt + 7 + 28` = 35. That lands the grace period itself just under the 30
  days `RETENTION_DAYS.push_subscriptions` (`src/features/records/retention/rules.ts`) gives the
  closest analogue in the server-side table — a *device* credential, kept only
  while its trip is near, "pure blast radius" afterwards. The reasoning there
  applies with more force here, not less: this is a shared boat tablet holding
  emergency contacts and medical blockers, not a row in a managed database.

`src/features/boarding/offline/store.test.ts` asserts both bounds rather than trusting this
comment, the same way `retentionWindowsOutlastStripeRetries` does for Stripe.

It lives here rather than beside the other windows in `offline-manifests.ts`
because it is a rule about *this store's* deletion behaviour — nothing that
merely reads a snapshot has any use for it.

## purgeOfflineManifestsExceptShop

Deletes every device record belonging to a shop other than the one the
caller is currently signed into. This store has never been
shop-scoped — it's keyed purely by tripId, per browser origin, not per
shop — so a device shared across shops (a freelance captain, a resold or
reassigned boat tablet) could otherwise accumulate another shop's roster
indefinitely. Call this with the server-verified shop slug from
GET /api/offline-manifests/upcoming or GET /api/offline-manifests/identity
(never a client-supplied value, and never one read off a snapshot this
device already holds) any time either endpoint is reached, so the moment a
different shop's staff authenticates on this device, the previous shop's
cached manifests stop being readable — see ADR
20260726-shopwide-offline-manifest-priming.

Never deletes a record still holding an unsynced (`pending`) roll-call
event: that event cannot be reconciled under a *different* shop's session
(the server would look it up against the wrong tenant and reject or
misattribute it), so deleting it here would destroy the only copy of that
evidence for good. It's left in place — the same least-bad tradeoff
`loadOfflineManifest` already makes for the single-shop expiry case,
applied here too.

**That reprieve is bounded, and not by this function.** It lasts until the
original shop's own session next reconciles it, or until
OFFLINE_MANIFEST_PENDING_GRACE_MS past the record's expiry, whichever comes
first — and the ceiling is enforced inside `loadOfflineManifest`, which this
function reads every candidate through. So a past-ceiling record is already
gone by the time the pending check below looks at it (`current` is null), and
there is deliberately no second copy of the rule here to drift from the
first. Before that ceiling existed, "until the original shop signs in again"
was the only bound on record that never had to arrive at all — see
OFFLINE_MANIFEST_PENDING_GRACE_MS for why that is a finding rather than a
tradeoff.

The pending check and the delete both run under this trip's
`withManifestLock`, re-reading the record once the lock is held rather than
trusting the snapshot `listOfflineManifests` returned before it — otherwise
a concurrent `appendOfflineRollCall` (a second tab still has that foreign
shop's offline roll-call view open) could record a new pending event
between that read and this delete, and this would erase it anyway despite
the filter above having correctly seen "no pending events" a moment
earlier. Every other mutator in this module already goes through the same
lock for exactly this read-then-write race; this one hadn't.
