# 20260726-shopwide-offline-manifest-priming — List every saved manifest at one shell, prime the whole board automatically

- **Status:** Accepted
- **Date:** 2026-07-26
- **Extends:** [20260718-offline-manifest-snapshots](20260718-offline-manifest-snapshots.md) and
  [20260726-manifest-offline-copy-automation](20260726-manifest-offline-copy-automation.md). Both stay
  in force as-is — the encrypted per-trip record shape, freshness tiers, retention window, idempotent
  roll-call reconciliation, and the never-cache-an-authenticated-response boundary are unchanged. This
  record only widens *when* a trip's snapshot gets saved and *what a captain sees* when they land on
  the offline shell with no specific trip in mind.

## Context

Both prior records assumed a captain opens one trip's live manifest, which is what saves that trip's
device copy and what primes the service worker/offline shell in the background. That leaves two gaps
in practice: a captain who lands on `dive.day` cold (a bookmark, typing the domain, a home-screen PWA
icon) with no signal has nothing to look at even though other trips' copies may already be saved on
the device, and a copy only exists at all for a trip whose live manifest someone happened to open —
today's schedule board doesn't page through every departure, so a same-day trip nobody clicked into
has no offline safety net.

## Decision

**A list, not just a single roster.** The offline shell (`/offline-manifest`) grows a list-first view:
with no `?trip=` in the URL it enumerates every snapshot on this device (title, departure time,
freshness pill, diver count), soonest-departure-first so the next boat leaving is always on top, each
linking to its own `?trip=<id>` detail — the existing single-trip roll-call view, unchanged. With
nothing saved yet, it says so plainly, same as today. A record kept alive past its own retention window
only because it still holds an unsynced roll-call event (`loadOfflineManifest`'s existing rule) is
labeled distinctly as expired rather than showing the same freshness pill an ordinary, still-usable
stale copy gets — the two read identically otherwise, and only one of them can still take a new roll
call. Reconnecting on this list view reconciles every listed trip that has a pending event, not only
whichever one a captain happens to open next, so a change recorded offline for a trip nobody revisits
individually doesn't sit pending indefinitely.

**The root path falls back to that list, not the browser's offline error.** `manifest-sw.js` gains a
navigation handler for `/` (root only — the marketing home page, exactly the two characters typed for
"dive.day"): network-first, and only on a fetch failure does it redirect to the offline shell. Online,
`/` is untouched — still the marketing page. This mirrors the existing per-trip live-manifest fallback
(20260718) at one additional, narrowly-scoped route rather than a generic "any failed navigation" catch
-all, which would swallow failures on pages (settings, booking) that have no business showing a
manifest.

**Amended 2026-10-23:** "a fetch failure" now includes no answer within four seconds when the device
has the shell saved ([20260718](20260718-offline-manifest-snapshots.md), amendment of the same day).

**Amended 2026-12-04 (mobile-dock-01):** the installed app's start address is `/shop`, and an
installed app opened at sea showed the browser's offline error. Every `/shop/**` navigation now
falls back to that list too, but only when the request fails outright: a slow desk page is still
waited for, since only the roll call, the counter and `/` have a saved copy worth cutting the wait
short for.

**Every trip in a 48-hour rolling window auto-saves, not just the one page open.** A new client
component (`OfflineManifestAutoSave`) mounts in the staff shop layout — present on *every* `/shop/**`
page a signed-in staff member visits, not only the manifest page — and fetches
`GET /api/offline-manifests/upcoming` (staff-session-gated, tenant-scoped to the caller's shop) on
mount, on `online`/visibility triggers, and on the same 5-minute interval as the existing single-trip
auto-save (20260726). That endpoint returns the serialized manifest payload for every `scheduled` trip
that starts within the next 48 hours *or is already underway* (departed, not yet ended) — the window is
a lower bound on `endsAt`, not `startsAt`, specifically so a trip mid-charter still gets its after-dive-
checkpoint copy auto-saved instead of needing someone to have opened its live manifest first, and the
upper bound is applied in the database query itself rather than filtered after fetching every future
trip. The component calls the existing `saveOfflineManifest` for each one, unchanged in shape or
encryption from the single-trip path. Priming the service worker (`primeOfflineManifestShell()`) also
moves here, so visiting *any* shop page — not specifically a trip's manifest — registers the worker and
caches the shell. Mounting itself is gated to a signed-in staff member viewing *their own* shop (several
`/shop/[shopSlug]` pages were once partly unauthenticated (the public schedule and course pages, held open by an allowlist); those surfaces moved to `/s/[shopSlug]` (ADR 20260803-public-shop-namespace), and this layout is
reachable by a signed-out visitor, a diver account, or staff signed into a different shop entirely);
without that gate the component would still mount and poll a 401 every five minutes for anyone else who
lands on those pages, or — for staff of a different shop — save their own shop's roster in the
background while the visible page belongs to someone else's.

**A single first-ever save must not corrupt every later one.** `saveOfflineManifest` for several
different trips can now run concurrently the first time a device has never held any snapshot at all
(nothing existed before this to trigger more than one trip's save at once). The device's per-record
encryption key is generated lazily on first use; without serializing that lazy generation, two
concurrent first-time saves could each observe "no key yet," each generate and persist a *different*
key, and leave every record but the last one permanently undecryptable under whichever key survived.
Key generation is now guarded by its own lock (separate from the existing per-trip lock), so only the
first caller ever generates one and every other caller reads back what it wrote.

**48 hours, chosen deliberately over "all upcoming" or "today only".** All upcoming trips indefinitely
would cache emergency-contact and medical-readiness data for departures a shop books weeks out, the
largest privacy footprint for the least operational benefit — a captain does not need next month's
roster on their phone today. "Today's trips only, primed from opening the schedule board" was
considered and rejected: it still requires a staffer to have opened the schedule that specific day
before signal drops, which is the exact gap this record closes. 48 hours covers "today and tomorrow" in
every timezone without the board needing to be open at any particular moment, and matches the existing
`trip_reminder_24h`/`trip_reminder_7d` cadence's shortest window as a familiar precedent for what
"upcoming" means operationally here.

**What "automatic" cannot mean.** There is no cross-browser background execution model this can lean
on — no Periodic Background Sync on iOS Safari (the primary boat/dock device), and the one-off
Background Sync API is Chrome-only and still requires a foreground registration first. "Automatic"
here means *no manual per-trip action required whenever the app has any page open with signal* —
extending the existing timer/visibility/reconnect triggers to the whole 48-hour board instead of one
trip — not "saves while the browser or tab is fully closed." A shop where no staff member opens any
`/shop/**` page within 48 hours of a departure will not have that trip's copy refreshed, exactly as
today's single-trip design already depends on someone having the manifest open at some point.

**A device that changes shops gets its previous shop's copies purged, not just outgrown.** The
encrypted IndexedDB store (`src/features/boarding/offline/`) has never been shop-scoped — it is
keyed purely by trip id, per browser origin, with no notion of which shop saved a given record. Before
this change that was a narrow gap (reaching another shop's cached roster required already knowing its
trip's UUID); the list view turns that into a zero-knowledge, zero-auth browse of every record on the
device, and shop-wide auto-save means far more of a shop's board ends up cached without anyone having
opened it. A shared or reassigned device (a freelance captain working two shops, a boat tablet resold or
handed to a different operator) could otherwise accumulate one shop's medical/emergency-contact data
indefinitely alongside another's. `GET /api/offline-manifests/upcoming` always returns the caller's
server-verified shop identity (never a client-supplied value), even with zero trips in the window;
`OfflineManifestAutoSave` uses it to call a new `purgeOfflineManifestsExceptShop(shopSlug)`, deleting
every device record whose saved shop differs, every time the endpoint is reached. Since reaching this
endpoint requires an authenticated session and signing in requires a network connection, the first
online page load after a different shop's staff signs in on a device is exactly the moment the previous
shop's leftover records stop being readable — closing the realistic device-handoff window rather than
only slowing its growth. This does not change the pre-existing, already-accepted risk that anyone with
unlocked access to *this shop's own* saved copies can read them (20260718's threat boundary), only who
else's data can still be there. The purge fails closed: if it errors, the round aborts before saving the
new shop's trips, so a failure never leaves both shops' rosters readable side by side — the next trigger
(interval, focus, reconnect) tries the whole round again. One deliberate exception: a record still
holding an unsynced roll-call event is never deleted by this purge, even for a shop that no longer
matches — that event cannot reconcile under a different shop's session (the server would check it
against the wrong tenant and reject or misattribute it), so purging it would destroy the only copy of
that safety evidence outright. It stays — visible until the original shop's own session next runs a
purge and finds it resolved, or until `OFFLINE_MANIFEST_PENDING_GRACE_MS` past its own expiry,
whichever comes first, after which it is deleted regardless and the loss is reported on screen (see
the 2026-08-06 ceiling amendment below; the first of those two is not guaranteed to arrive at all,
which is why the reprieve needed an end). It is the same trade-off 20260718 already accepts for a
single shop's own expired-but-pending records, extended here across the tenant boundary rather than
overridden by it — and bounded in both places.

Three follow-up correctness fixes on top of that first pass, all from continued review:

- **The pending check and the delete now run under the same trip lock**, re-reading the record once the
  lock is held instead of trusting the list snapshot read before it. Without that, a second tab still
  holding the previous shop's offline roll-call view open could record a new pending event (via
  `appendOfflineRollCall`, which does take the lock) in the gap between "list says no pending events" and
  "delete this record" — the purge would then erase evidence recorded a moment after it checked. Every
  other mutator in this module already goes through this lock for exactly this class of race; the purge
  hadn't.
- **Shell priming no longer gates the purge.** `primeOfflineManifestShell()` and the purge used to run in
  the same unguarded sequence, so a priming failure (a full Cache Storage quota, for one) threw before the
  fetch/purge ever ran — leaving a device that just switched shops still holding the previous shop's
  roster on every retry until priming happened to succeed. Priming is now independently best-effort and
  never blocks the purge, which is the actual security-relevant step.
- **The offline shell's own reconciliation only ever syncs a trip belonging to whichever shop the browser
  is currently authenticated as.** The preserved-pending-event exception above has a failure mode of its
  own: the list view's reconcile pass used to sync *every* pending trip regardless of shop, so a
  preserved foreign-shop event would get submitted under whatever shop is currently signed in, rejected
  for a tenant mismatch rather than a genuine domain refusal, and then look "resolved" to the very next
  purge pass — which would delete it anyway, just one step removed. The reconcile pass now learns the
  current shop from the same server-verified endpoint the auto-save uses and skips any trip that doesn't
  match; if that identity can't be determined (offline, no session, a failed request), it reconciles
  nothing rather than guess.
- **Shell priming is now fully independent of the board fetch, not just decoupled from the purge.**
  Priming used to run only after a successful fetch of the trip window; a transient failure of that fetch
  (a network blip, a cold serverless start) skipped priming for the whole round, so a device that had
  never primed before could go an entire trigger cycle — mount, interval, reconnect — with no cached
  shell and so no root-path offline fallback, purely because an unrelated request had a bad moment.
  Priming now fires unconditionally at the start of every round, never gated on the fetch, the purge, or
  the save step succeeding.

**A preserved foreign-shop record always shows its own shop's name, not just its trip and time.** The
pending-event exception above means a record that legitimately belongs to a *different* shop can sit in
this device's list for as long as it stays unresolved. Before this fix, that record rendered with no shop
label at all — title, date, diver count, freshness pill, identical in every visible way to the current
shop's own trips — and opening it showed that other shop's full roster (names, emergency contacts,
readiness blockers) with nothing marking the boundary. The natural fix — compare each record's shop
against "the currently authenticated shop" and only label the mismatches — doesn't hold up: this view is
designed to work fully offline, and there is no reliable way to know "the current shop" without a network
round-trip, which is exactly the state this surface exists to work without. Every list row now shows its
shop's name unconditionally instead, native and foreign alike — simpler than conditional labeling, correct
in every connectivity state, and it closes the gap a `dive-domain-expert` review raised: a shared or
reassigned device could otherwise let one shop's staff silently browse another shop's medical-adjacent
roster with zero visual cue that it wasn't theirs.

**The freshness pill re-derives on a timer, not only at mount.** Freshness is computed inline from the
wall clock at render time, so nothing previously re-rendered this component as real time passed with the
page just sitting open — a captain who left the tab open past the 15-minute or 4-hour threshold would
keep seeing a freshness pill computed at whatever instant the page happened to last render, "Fresh copy"
included. A one-minute re-render tick (well under either threshold's own granularity) now forces the
computation to re-run against the current time. The single-trip live-manifest view (`OfflineManifestManager`)
has its own five-minute auto-refresh loop that incidentally re-renders it too, so this gap was specific to
the list view added here, not a pre-existing problem being fixed in passing.

**The list orders upcoming trips ahead of retained past ones, not by raw departure time alone.** A trip
kept past its own end date by the 7-day post-trip retention window (20260718) has an earlier `startsAt`
than anything still ahead of it, so a plain ascending sort would put an old, already-departed trip at
the top of the list once a shop's board has run a few operating days — the opposite of "the next boat
leaving is always on top." `listOfflineManifests` partitions into not-yet-ended trips (sorted soonest
first) ahead of already-ended ones (also sorted soonest-first among themselves), rather than a single
sort across both.

**Known residual gap: a cancelled trip's already-saved copy stays listed and boardable until it expires
on its own.** The window endpoint stops returning a cancelled trip going forward (it only ever selects
`scheduled` trips), but nothing tells the device to actively remove a copy it already saved before the
cancellation — the client only ever upserts what a response contains, it never deletes on a trip's
absence from one. The server-side safety net this relies on is real, not assumed: `recordRollCall`
re-checks the trip is still `scheduled` before accepting any event, offline-sourced ones included, so a
roll-call action recorded on-device against a since-cancelled trip's stale copy is rejected on
reconciliation exactly like any other stale-manifest mismatch (readiness that changed, a diver removed)
— it never silently overwrites live history. The residual cost is operational, not a safety-invariant
break: a captain can act on a cancelled trip's copy believing it succeeded, offline, until reconnecting
surfaces the rejection. Building an active invalidation signal (the device telling the server which
trip ids it holds, the server telling it which are stale) is real new protocol surface deserving its own
design, not a rider here; revisit if cancellations close enough to departure to matter in practice turn
out to be common enough for this friction to be worth closing.

**Amendment (2026-08-06): the tenant question got an endpoint of its own.** Everything above stands,
with one correction to *how* the offline shell learns which shop this browser is signed in as. It was
reading that one string out of `GET /api/offline-manifests/upcoming` — a response carrying the shop's
entire 48-hour board: every diver's name, emergency contact and readiness blocker, pulled onto a shared
boat tablet, used for `shop.slug`, and thrown away unread (review 20260802, action item 12). It now
calls **`GET /api/offline-manifests/identity`**, same staff gate and same session-derived shop scope,
which answers `{ shop: { slug } }` and nothing else — no roster, no names, not even a count of them.
`OfflineManifestAutoSave` and the service worker's `refreshSavedManifests` still call `/upcoming`,
because they are there for the board, and `/upcoming` still carries `shop` so neither pays a second
round trip for a string it is being handed — which also means an already-deployed offline shell held in
a device's `v2` cache keeps working unchanged against it.

A separate path rather than an `?identityOnly=1` flag, because the two are different questions with
different consequences: a dropped or mistyped query parameter degrades to the *roster*, silently, with
a 200, whereas a path cannot fail open that way; a request logged against this path is legible as
identity-only without anyone reading its query string; and the two have different costs (one
primary-key row read against a trip window plus per-trip manifest assembly) on the surface with the
worst network in the product. Both routes now send `Cache-Control: private, no-store`, which the
roster route never had. On the identity route that header is load-bearing rather than hygienic: a
cached answer on a shared boat tablet tells the *next* shop's browser it is the *previous* shop, so
`purgeOfflineManifestsExceptShop` would delete the current captain's manifests and preserve the
previous shop's roster — both directions of the bug this check exists to prevent, at once.

**Amendment (2026-08-06): both routes gate on live roles, not the ones the token was stamped with**
(F4, security review of this PR). Both handlers checked `isStaff(session.user.roles)` — the roles
baked into the JWT at sign-in. No `maxAge` is set on the session (`src/lib/accounts/auth.config.ts`), so
NextAuth's 30-day default applies, and `/api/**` is excluded from the edge gate (`src/proxy.ts`), which
leaves each handler's own `auth()` as the only wall. A staffer removed from a shop therefore kept
pulling that shop's complete 48-hour board — diver names, emergency contacts, readiness and medical
blockers — from any device they were still signed in on, for up to a month after they stopped working
there. Both routes now re-read `loadActiveStaffRoles(db, shop.id, session.user.personId)`
(`src/db/accounts/authz.ts`) and refuse unless it returns live staff roles, closing the same revocation window
the H-20260724-staff-role-reach surfaces already close: null for a deleted person, a disabled account, or someone who was
never this shop's.

Three properties of the sequence are deliberate, and each is pinned by a test:

- **The unauthenticated refusal still happens before any database work.** The token check stays first
  as a *pre-filter* — a caller with no session, or one whose token never claimed a staff role, is
  refused without costing a connection. Only an authenticated caller whose token might be stale pays
  for the row read.
- **The live check runs after the shop lookup, not before.** `loadActiveStaffRoles` is shop-scoped, so
  a session pointing at a shop row that no longer exists would find no person and answer 401 where the
  offline shell is owed a 404. "The tenant cannot be established" is a different fact from "you are no
  longer their staff"; nothing has been disclosed to the caller at either point, and the two refusals
  are one primary-key row read apart.
- **The new refusal carries `Cache-Control: private, no-store` like every other response** from these
  routes. It is still an authenticated, per-session answer on a shared tablet.

The identity route discloses only the caller's own shop slug — which their token already carries — so
fixing it changes no exposure. It was fixed anyway, and the two gates are now byte-identical: two
checks that read the same and behave differently is how the next reader copies the wrong one, and this
pair sits either side of the largest personal-data body in the product. The refusal is the same
`401 { error: "authentication_required" }` these routes already return to a signed-in diver, rather
than a new 403 — a demoted staffer is that same case discovered one row read later, and both clients
(`OfflineManifestAutoSave`, the worker's `refreshSavedManifests`) branch only on `response.ok`.

The sibling staff API routes — `/api/offline-manifests/sync`, `/api/search`,
`/api/trips/[id]/manifest-events` — were followed up in the same series and now carry the same
live-roles gate, each sequenced against its own tenant answer rather than copying this one's. Search
answers an unresolvable tenant with an empty result set rather than a status, so its check sits below
that branch; the other two read no shop row at all, so theirs go first, which additionally stops a
revoked caller telling a real trip id from an invented one. The sync route's gate also runs ahead of
body parsing, so an unauthorized caller's batch is never read, and the manifest-events stream is
checked at subscribe time only — bounded by its own `STREAM_TTL_MS` retirement, after which
`EventSource` reconnects into a fresh `GET` that runs the whole gate again.

Still open, and the reason these fixes were needed one route at a time: `recordRollCall`
(`src/db/boarding/manifests/`) authorizes with its own `person_roles` join that checks neither
`people.deleted_at` nor `user_accounts.status`, so the *writer* still accepts a deleted person or a
disabled account holding a stale role row. Every route above it now refuses them, but a future call
site would inherit the hole. And `src/lib/accounts/auth.config.ts` sets no `session.maxAge`, so NextAuth's
30-day default is what every one of these gates exists to bound — shortening it would shrink the
class rather than patching its members.

**Amendment (2026-08-06): the purge refuses a slug it cannot trust, and the service worker stops
crossing tenants.** A security review of the identity endpoint above found the two ways this design
could still be walked past.

The first is the purge's own signature. `purgeOfflineManifestsExceptShop(currentShopSlug)` deletes every
record whose shop does not match, so `""`, `undefined` or `null` makes *every* record a mismatch — the
signed-in shop's copies included — and wipes the device. Nothing about that is hypothetical: the offline
shell validated its slug, while `OfflineManifestAutoSave` reached the same function through
`(await response.json()) as OfflineManifestUpcomingResponse`, a cast rather than a parse, which yields
`undefined` for `body.shop.slug` on a malformed 200 and does not throw on the way past. The refusal now
lives in the store, at the chokepoint, rather than at either call site: a caller-side check protects only
the callers that remember to write one, and putting it in the one function every path must go through
means every present and future caller inherits it. The parameter stays typed `string`, so a caller that
*knows* it may be holding `undefined` is still a typecheck failure rather than a silent no-op. The
callers were fixed too — one shared parser (`offlineManifestShopSlug`, in `src/lib/boarding/offline-manifests.ts`)
reads the tenant out of either route's body, destructuring the route's own declared response type so a
rename is a build failure rather than a parser that quietly answers null forever, and a round that cannot
establish its tenant now abandons itself rather than saving a board without purging first.

The second is the service worker, and it is the one that destroys evidence. `flushPendingRollCall`
iterated every envelope on the device and submitted it under whatever session the tablet currently
holds — precisely what the page-side reconcile pass above was fixed *not* to do, and with the same
consequence, one step further along: the sync route scopes to `session.user.shopId`, so a foreign shop's
event returns `rejected`; a rejected event is no longer `pending`; and the pending-event exception that
keeps a foreign record alive therefore stops protecting it, so the next purge deletes it. Shop A's
captain records roll call offshore, the tablet is handed to shop B, a push arrives with no page open,
and the only record of who came back aboard is gone — with no screen to say so. The worker now resolves
the tenant once through `GET /api/offline-manifests/identity` (the same lookup the shell uses, shared
rather than copied — the worker is bundled out of its own tsconfig project and cannot reach a client
component, so the shared piece lives in the framework-free module both can import) and skips any
envelope whose snapshot names a different shop; if the tenant cannot be established at all — offline, a
401, a 404, a body of the wrong shape — it reconciles nothing and rethrows so the browser retries the
sync tag later, rather than guessing. It also skips the lookup entirely when nothing is queued, so a
push on a quiet phone costs no extra request. Separately, `refreshSavedManifests` already had the
server-verified tenant in hand from `/upcoming` and was writing the board without acting on it, so a
worker-only refresh wrote shop B's whole 48-hour roster in beside shop A's resident records; it now runs
the same purge, in the same fail-closed order, that `OfflineManifestAutoSave` does.

**Amendment (2026-08-06): the pending-event reprieve has a ceiling, and the shell repaints when a
record is taken out from under it.** Two further findings from the security review of that work.

**F3 — the exception above had no end.** The bound this record stated for a preserved foreign-shop
record was "until the original shop's own session next runs a purge pass and finds it resolved". That
is not a bound: a pending event can only reconcile under the shop that recorded it, so if that shop's
staff never sign into this tablet again — a freelance captain who moves on, a boat sold, a tablet
reassigned — the moment never arrives and the record is retained past both the 14-day and the 7-day
window, forever. `/offline-manifest` has no auth gate by design (the shell has to open with the radio
off), so "forever" means anyone holding the tablet can read that shop's diver names, emergency
contacts and readiness/medical blockers, with no session, indefinitely. An unbounded exception to a
retention rule is not a retention rule, and this one sat on the largest personal-data body in the
product.

`OFFLINE_MANIFEST_PENDING_GRACE_MS` (`src/features/boarding/offline/`) is the ceiling: **twice
`OFFLINE_MANIFEST_MAX_RETENTION_MS`, so 28 days past the record's own `expiresAt`**, after which it is
deleted whatever is queued on it. Expressed as a multiple of the retention constant rather than as a
new number, so shortening retention shortens this with it. It is long enough that a real trip's events
always get their chance — a record only reaches the ceiling after it has already expired, at most 7
days after the boat came home, so this is four further weeks of any signal, any sign-in by the shop
that recorded it, any push the worker wakes on; longer than a liveaboard charter, a crew rotation, or
a tablet away for repair. And it is short enough that "indefinitely" stops being true: 42 days from
the save at the very worst, 35 from the trip itself, with the grace period landing just under the 30
days `RETENTION_DAYS.push_subscriptions` gives the closest analogue in `src/features/records/retention/rules.ts` — a
device credential, useful only while its trip is near, pure blast radius afterwards. Both bounds are
asserted by tests rather than left to this paragraph, the way `retentionWindowsOutlastStripeRetries`
is.

The rule lives in `loadOfflineManifest`, the one function that decrypts a record and decides whether
it still exists, so `listOfflineManifests` and `purgeOfflineManifestsExceptShop` inherit it instead of
carrying second copies to drift — the same chokepoint discipline the purge's own slug guard follows.
That placement is what makes the bound hold for the device this finding is about: **opening the shell
is enough**, with no session, no network and no purge pass, because the read itself is the eviction.
IndexedDB has no background expiry, so the guarantee is precisely "no read after the ceiling ever
returns it", exactly as the ordinary retention window has always worked here.

**And the loss is surfaced, not dropped.** A pending event is unsynced evidence of who came back from
a dive, so deleting it silently is its own harm. The store writes a durable note of each discard —
trip, shop name, how many changes were lost, when — and the offline shell reports it on every branch
until a human acknowledges it. Durable rather than a return value from the delete, because the delete
usually happens where there is no screen at all: the service worker's push refresh, or
`OfflineManifestAutoSave` inside the staff shop layout. A returned value would be dropped by exactly
the callers whose loss nobody would otherwise hear about, which is the shape of the worker bug fixed
earlier the same day. The note deliberately carries no diver, no emergency contact, no booking id and
no captain's note — it must not quietly re-retain the roster the discard exists to remove — and it
lives beside the encryption key rather than in a new object store, because bumping `DB_VERSION` would
make an older cached shell's `indexedDB.open(name, 1)` fail with `VersionError` and brick the storage
of the exact stale-but-working dock copy this feature exists for.

**F5 — the single-trip view did not repaint when the purge deleted the record it was showing.** The
re-read after a purge only ever touched the list branch, so on `?trip=<id>` the component kept
rendering the in-memory envelope of a record that no longer existed, and every Board / Not-boarded
button then raised `OfflineManifestError("unavailable")` with the generic copy: a roster that looks
fine at the dock, with dead buttons and a refusal that explains nothing. The asymmetry was deliberate
once — blanking the screen a captain is actively reading is its own harm, and a vanished list row
costs a link rather than the working surface — but it does not survive what the record actually is.
The cross-shop purge can only delete a record belonging to a *different* shop than the session the
tablet now holds, so what stayed on screen was another shop's diver names, emergency contacts and
readiness/medical blockers rendered with no session behind them: the exact exposure the purge exists
to end. Nothing on it could be acted on either, and a roster that cannot record is worse than no
roster, because it reads as a head count being kept.

So the trip branch repaints too — but never to "Nothing saved on this phone yet", the one sentence the
captain already knows is false. The empty state names the cause (a different shop is signed in on this
tablet, and roll call for that trip belongs on that shop's own live manifest), and the reasoning now
sits in the code beside the list-branch guard that used to make the asymmetry invisible. Two things it
refuses to do: repaint on a *failed* store read — "gone" and "couldn't ask" are different answers, and
only the first takes a manifest off a captain's screen — and repaint a record that survived the purge
because it still holds unsynced evidence. When the vanished record was this shop's own, the ordinary
empty state stands; only a genuine tenant mismatch gets the sentence about another shop.

## Alternatives considered

- **Register the auto-save fetch from the marketing home page (`/`) instead of the shop layout** —
  rejected: `/` is public and unauthenticated (ADR's public-route allowlist), so it can never safely
  request tenant-scoped roster data. Priming from the authenticated shop layout is the only place that
  can call the new endpoint at all.
- **A generic offline-fallback for any unmatched navigation** — rejected for the same reason
  20260718 scoped its fallback to one route pattern: a captain hitting a genuine dead page (a typo'd
  URL, a page that requires network) should see that, not be redirected into a manifest list that has
  nothing to do with what they were trying to open. Root is added as a second explicit pattern, not a
  wildcard.
- **`?identityOnly=1` on the roster route instead of a second route** — rejected (2026-08-06, see the
  amendment above): the failure mode of a missing flag is the full roster returned with a 200, which is
  exactly the exposure the change exists to remove, and the two questions differ in cost, cacheability
  and what a future authorization change would want to do to each.
- **Require a `?shop=` slug on the offline shell instead of purging leftover records** — rejected: a
  shop slug is not a secret (it's in every staff-facing URL), so requiring it as a display filter would
  add friction without adding a real access boundary, and it does nothing about data already sitting in
  IndexedDB for a shop no longer in use on this device. Purging at the point a new shop authenticates
  removes the data itself rather than just hiding it behind a guessable parameter.
- **Do nothing — treat this as the same "unlocked device" risk 20260718 already accepted** — rejected;
  20260718's accepted risk was one staffer's own device holding their own shop's data, discoverable only
  by whoever already knew a trip's UUID. Shop-wide auto-save plus an enumerable list changes both the
  volume (a full 48-hour board instead of one clicked trip) and the discoverability (a list, not a UUID
  guess) enough that it is a materially different exposure, not a restatement of the same one.
- **All upcoming trips, uncapped** — rejected above; revisit only if a shop reports the 48-hour window
  missing a trip they needed offline, which would be evidence the window itself (not the uncapped
  alternative) needs widening.
- **A dedicated "download the board" button** — rejected; the whole thrust of 20260726 was removing
  manual steps from a safety surface, and a button reintroduces exactly the "captain who forgot to tap
  it" gap both prior records exist to close.

## Consequences

More trips' emergency-contact and readiness data end up cached on a device than before — every trip
in the rolling window, whether or not a staffer looked at it — a deliberate, bounded widening of the
threat/failure boundary already accepted in 20260718 (encryption reduces exposure from copied storage,
not from an unlocked device or a same-origin script compromise). The retention window, freshness
tiers, and lack of a delete button are unchanged, so a trip that departs and clears its post-trip
retention window still ages out the same way. The new endpoint reads more of the schedule per call than
any per-trip manifest fetch has before; if a shop's near-term board ever grows large enough for this to
be a real cost, cap or paginate it then — the 48-hour window itself already bounds it in the common
case. Revisit the window after field tests the same way 20260718 anticipated for its own thresholds.
The device store now purges on shop mismatch (above), so a device that changes shops stops holding the
previous shop's data as soon as the new shop's staff is online once — but a device that stays offline
throughout a handoff, or one where the new shop's staff never opens a DiveDay page, keeps the old
data until its own retention window lapses, same as any other accepted-storage-eviction gap in this
design. That window now genuinely lapses for every record, including one holding roll call that never
synced: `OFFLINE_MANIFEST_PENDING_GRACE_MS` caps the reprieve at 28 days past expiry (see the ceiling
amendment above), and the cost of that cap — a queued roll-call event thrown away — is reported on
screen rather than taken quietly.

**Amendment (2026-10-28): retain foreign pending evidence, but hide its details after tenant verification.**
The earlier choice to show every saved shop label and full roster in every connectivity state did not
adequately separate useful offline access from a verified cross-tenant session. A saved trip's own
snapshot is not proof of the currently authenticated shop. The user's settled product choice accepts
that an unverified shared device may show actionable, non-name/non-note-text loss references offline,
because no online tenant evidence exists there. Once the server verifies a shop, the root list, selected
trip and discarded-note notices are filtered to that shop immediately, before the asynchronous purge
finishes. Foreign pending events remain encrypted in IndexedDB and are never submitted under the wrong
tenant; they become visible again when their own shop is verified. This preserves recovery without
showing another shop's trip title, shop name, roster, or loss references in a verified session. The
tradeoff is explicit: offline pre-verification references can still expose cross-shop metadata on a
shared device. No tenant-confidentiality guarantee applies while identity cannot be verified.

**Amendment (2026-10-28): tenant purges are ordered across tabs and workers.** A hook-local generation
cannot fence a delayed response handled by another tab or the service worker. Each authenticated
tenant request now reserves a monotonically increasing IndexedDB round before sending the request.
Network-derived writes (the autosave/worker snapshot, a live snapshot and sync reconciliation) must
present the round reserved before their request. Their IndexedDB write checks that token in the same
transaction as the envelope write, so an older response cannot become the newest round by arriving
late. Local offline marks do not advance tenant ordering; their pending state is recorded with the
encrypted envelope and checked atomically by purge. A purge's final decision and delete are one
read/write transaction across the counter and manifest stores, and it proceeds only when its request
is still newest, the row still names another shop, and it has no pending events. This closes the gap
where an old Shop B response could delete a newer Shop A copy after a B-to-A switch, or write stale
snapshot/sync data after a newer tenant verification. The row carries only the shop slug and
pending-event count outside the encrypted envelope so the transaction can recheck those conditions
without decrypting inside IndexedDB; neither field contains a person name or note. Missing metadata
fails closed by retaining the row. The offline shell version advances with the service-worker change.

**Amendment (2026-12-23): a write lost to a newer round is not a shop switch.** The store refuses it as
`round_superseded`, apart from `shop_changed` (the server's 409, or a payload or copy naming another
shop). On `shop_changed` the saved copy still hides its roster at once. On `round_superseded` the roster
stays on screen and a verification decides: the one this tab already began, or one fresh check when
another tab or the worker began the round. A second loss before any sync lands starts no further check,
so two tabs cannot answer each other's rounds without end; the next focus, reconnect or send asks again.
The tradeoff: after a real switch in another tab, the previous roster stays up until that check answers.
