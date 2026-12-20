# Capability telemetry runbook

Every prefix in `CAPABILITY_ROUTE_PREFIXES` (`src/lib/platform/capability-urls.ts`)
carries a bearer capability in the path itself — anyone holding the URL has the
access it grants. Today that is `/waivers`, `/ready`, `/recap`, `/verify`,
`/email-sign-in`, `/diver-sign-in`, `/reset-password`, `/invite`, `/confirm-contact`, `/claim`, `/calendar` and `/unsubscribe`. **That list is the
authority and this sentence is a copy of it**; read it there rather than
counting here, because a count in prose is the thing that goes stale — this
paragraph said "a ninth capability" while the list held fourteen.

Three more travel as *query parameters* instead of path segments, and
`CAPABILITY_QUERY_PARAMS` holds them: `?booking=` (the schedule-confirmation
`confirm` purpose, including in the URL Stripe checkout redirects back to),
`?handoff=` (the ten-minute booking handoff), and `?gate=`. `?gate=` is the odd
one — it is not a bearer credential at all, since its signature unlocks a
sentence rather than a resource and verification is bound to an id already in
the path. It is redacted for what its value *says*: a person id sitting beside
the certification level that person holds. So it needs no revoke row below, and
the next sweep should stop re-finding it as a hole.
`src/app/observability.ts` (`redactCapabilityUrl`) redacts both shapes:
`CAPABILITY_ROUTE_PREFIXES` rewrites the path-segment tokens to their
template form (e.g. `/waivers/[token]`), and `CAPABILITY_QUERY_PARAMS`
redacts each of those query values on *any* path — before Vercel Analytics or
Speed Insights ever see the event; see `src/app/observability-client.tsx` for
the single mount point both SDKs go through (CR-001, hardened after a
security review found the `confirm` token unprotected in the original fix).
`/forgot-password` carries no token in its URL at all — the email is a POST
body field — so it needs no redaction entry. Ordinary public/staff routes
pass through untouched.

All of this is redaction *inside this application's process*, and there is a
second, larger copy of the same URLs it can never reach — see
[What redaction cannot reach: the platform's access logs](#what-redaction-cannot-reach-the-platforms-access-logs).

## Sentry diagnostic text

Sentry's project Data Scrubber and Default Scrubbers must remain enabled. Project rules
cover password-labelled diagnostic text and password-reset/email-sign-in URLs; this is
server-side processing, not a guarantee that arbitrary unlabelled secrets can be recognized.
Never deliberately log a password or a login link. Recheck the rules with fake credentials
when changing the Sentry project or SDK; do not use real credentials as probes.

The application retains its request-body, cookie and credential-header exclusions and
capability-URL handling. It does not recursively clone and scrub arbitrary error objects.
A synthetic-event check found that project rules cleaned messages and breadcrumbs but left
stack-frame filenames and their derived issue culprit unchanged. `redactEvent` therefore
also cleans frame `filename` and `abs_path` URLs before sending the event. Its focused test
uses fake login URLs and preserves ordinary error context.

## Auditing existing telemetry for leaked tokens

Events sent before this change (or before the `confirm`-token fix landed)
may still contain raw tokens. To check:

1. Open the project in the Vercel dashboard → **Analytics** → **Pages**, and
   separately **Speed Insights** → **Pages**.
2. Filter/search for `waivers/`, `ready/`, `recap/`, `verify/`,
   `reset-password/`, `invite/`, `claim/`, `confirm-contact/`, and `calendar/`
   path prefixes, **and
   separately** for `/s/*/trips/` paths carrying a `?booking=` query parameter —
   the redaction covers both shapes, but they don't share one filter.
   (`/calendar/[token]` is fetched by calendar clients rather than browsers, so
   it rarely appears in Analytics at all — check it anyway; a staff member who
   opens their own feed URL in a browser once puts it there.)
3. Any row showing a path *longer* than `/waivers/[token]`, `/ready/[token]`,
   `/recap/[token]`, `/verify/[token]`, `/reset-password/[token]`,
   `/invite/[token]`, `/claim/[token]`, `/confirm-contact/[token]`, or
   `/calendar/[token]` (i.e. an actual
   token string), or a
   `/s/*/trips/*` row whose `booking` parameter isn't the literal string
   `[token]`, is a historical leak.
   Export or note the affected paths, then rotate/revoke per capability type
   below.
4. Vercel raw analytics data has a fixed retention window; once it rolls
   off there is nothing further to audit for that period.
5. Then audit the **access logs** separately. They are a different store with a
   different window and no redaction at all — the steps are in
   [What redaction cannot reach](#what-redaction-cannot-reach-the-platforms-access-logs)
   below, and a token found there is rotated through the same table.

## Rotating or revoking an exposed capability

| Capability | Storage | Can it be revoked/rotated? |
| --- | --- | --- |
| Release link (`/waivers/[token]`), mailed or texted for a release with no seat only (issue #3983) | Hashed, expiring (7 days), one-time row in `capabilities` (`purpose = 'release_link'`) naming one release (`waiver_record_id`); never returned to staff | Yes — replacing a contact (not adding one, #4057) revokes every link to the person's releases; an erasure deletes them; signing through any link to the release leaves the others opening nothing. A resend adds a link and revokes none (`.claude/rules/ux-over-hardening.md`), so to kill one exposed link set `revoked_at` on its row. A release link never opens a seat's release. The diver's self-serve rescue from a dead one (`emailFreshWaiverLink`) mails a fresh one to the address on file and sends nothing while a live link exists (`current_link_live`). |
| Counter tablet's waiver link (`/waivers/[token]`, shown as a QR on the party waiver panel) | Hashed, expiring (end of the departure day, or of the day it was copied; issue #4064), one-time row in `capabilities` (`purpose = 'waiver_link'`), opening on any phone (only the phone that saved through it is shown its saved answers), naming one release (`waiver_record_id`), never shown as a URL to staff | Yes — set `revoked_at` on its row (a fresh QR for the same release leaves the one before working); signing spends it, and signing through any other link leaves it opening nothing; it opens nothing once the seat changes hands, is held or cancelled, the release is superseded (a template change, a diver merge), or the person is erased (the row is deleted). It opens no doctor's page and no readiness link. |
| Readiness link (`/ready/[token]`) | Expiring, revocable row in `booking_capabilities`, its URL derived from the row id and an HMAC tag ([ADR 20261104-derived-booking-link-tokens](../architecture/decisions/20261104-derived-booking-link-tokens.md)) (`purpose = 'readiness'`; see `src/db/bookings/booking-capabilities.ts`, [ADR 20260723-booking-capabilities](../architecture/decisions/20260723-booking-capabilities.md)) | Yes (CR-002) — a seat's release is sent as this link's `/waiver` page, mailed or texted to the contact on file and never shown to staff to copy ([ADR 20261105](../architecture/decisions/20261105-waiver-folds-into-the-thread.md)), so revoking it also takes back the Sign step. Call `revokeBookingCapabilities(db, { shopId, bookingId, purpose: "readiness" })`; a cancelled booking's outstanding links also fail closed automatically. A booking holds at most one live link per purpose and audience (mailed, or shown in the browser): issuing hands back the live one, its expiry moved at least a day out, and replaces it only once it has expired, so a resend never closes the link a diver holds and a revoked link is not reissued by a resend; revoke and the next send mints a new one. Every lookup checks the tag before it reads a row, so a forged or mistyped URL costs no query. Issuing re-sends only a row under the signing version, so after a rotation older rows are replaced as their bookings are mailed. To kill every link signed under a key, drop that version from `BOOKING_LINK_SECRET` and `BOOKING_LINK_SECRET_PREVIOUS`. Version 1 (from `AUTH_SECRET`) verifies only while `BOOKING_LINK_SECRET_PREVIOUS` is unset, so the first rotation retires it; to retire it sooner without signing everyone out, rotate once (`BOOKING_LINK_SECRET=v3:…`, `BOOKING_LINK_SECRET_PREVIOUS=v2:…`). **One thing revocation does not close:** since issue #801 the dead-link page resolves the token through `staleBookingCapabilityForToken` — expiry *and* revocation relaxed — to name the shop and print the contact details that shop already publishes. It reads nothing else, and its return type is `{ shopId }` alone so it cannot key a booking read. That shop attribution lasts until the row is pruned ([after the prune](#after-the-prune-a-dead-link-names-no-shop)), so until then a revoked or expired readiness URL still tells its holder which shop issued it. Rotate the shop's contact details, not the token, if that is the exposure that matters inside that window. **Since issue #850 that page also offers a self-serve rescue** (`planReadinessLinkRescue`, then `sendPlannedReadinessLink`): whoever holds the dead URL can trigger a delivery *to the address already on the booking* and learn nothing — the token is never returned, rendered or confirmed back, and the caller receives a bare outcome code. It re-sends the booking's live mailed link when there is one (it may never have arrived), and refuses within `RESCUE_RESEND_COOLDOWN_MS` (15 minutes) of a readiness-link mail that went out (`current_link_live`), a bound decided under the booking lock from the delivery trail so it holds when the rate limiter fails open; a cancelled booking is refused by `issueBookingCapability`, which owns that rule. The booking id it needs comes from `staleReadinessBookingForResend` — a second, single-caller resolver rather than a widening of `staleBookingCapabilityForToken`, whose `{ shopId }`-only return type stays the guard for the page. Two rate-limit nets bound it: the page's per-IP `capabilityAction` bucket, and `readinessLinkResendByBooking` keyed on the **booking** so every stale URL ever issued for it spends from one 5/hour budget. **A called-off departure leaves the link one write** (UX sheet 2026-10-22, item 5; H-20261022-called-off-boat-offers): `verifyStrandedBookingCapability` accepts only an unrevoked, unexpired readiness link whose booking is live and whose departure *is* cancelled (so it never opens a link `verifyBookingCapability` would), and its one caller, the cancelled card's "Ask to move to …", files an Inbox move ask against that seat (`recordMoveAsk`). The offered boat is recomputed server-side for the link's own booking and shop and the posted trip id is only compared against it; nothing moves or is charged until the desk moves the seat. A revoked link still reads the card and is offered nothing. |
| Returning-diver receipt (`/ready/[token]`, post-hydration action only) | One-use `booking_capabilities` row (`purpose = 'returning_diver_receipt'`), bound by `source_capability_id` to the undelivered redirect readiness capability; its opaque device value (stored hashed in `returning_device_hash`) is held only in a 24-hour HttpOnly, SameSite=Lax cookie, never a URL or a PII-bearing field | Yes — redemption atomically revokes it; source readiness revocation, expiry, cancellation, identity hold, erasure, wrong booking/shop/person/trip, or use of the separately delivered readiness token all refuse. It is not a page capability and is never consumed by render/prefetch. Failure has no effect on the already-successful booking. The row follows the existing `booking_capabilities` retention window (90 days after expiry). See [20261028-returning-diver-device-memory](../architecture/decisions/20261028-returning-diver-device-memory.md). |
| Seat-claim link (`/claim/[token]`) | Derived, expiring, revocable row in `booking_capabilities` (`purpose = 'claim'`; same table/module as readiness, [ADR 20260804-seat-claim-links](../architecture/decisions/20260804-seat-claim-links.md)) | Yes — and treat an exposed one as high stakes while the seat is unclaimed: it lets its holder re-point that seat's identity to themselves (never any other seat, and never after departure). Call `revokeBookingCapabilities(db, { shopId, bookingId, purpose: "claim" })`; a successful claim also revokes **every** outstanding capability on the booking (all purposes), so a claim link is one-shot in effect, and a cancelled booking's or trip's links fail closed automatically. One live link per audience, as the readiness link. **Since ADR 20260827-first-light (decision 3) a *dead* claim URL names its shop**, the same way `/ready`'s does and with the same resolver relaxations — expiry and revocation, never the hash match — so an exposed claim URL attributes the shop that issued it even after the seat has been claimed, until the row is pruned ([after the prune](#after-the-prune-a-dead-link-names-no-shop)). It also says what became of the seat (trip or seat canceled, claimed, departed; `staleClaimSeat`), never who holds it. |
| Confirm link (`/s/[shopSlug]/trips/[id]?booking=[token]`) | Derived, expiring, revocable row in `booking_capabilities` (`purpose = 'confirm'`; same table/module as readiness) | Yes — call `revokeBookingCapabilities(db, { shopId, bookingId, purpose: "confirm" })`; a cancelled booking's or cancelled trip's outstanding confirm links also fail closed automatically (CR-003, hardened after a security review found trip cancellation alone didn't). One live link per audience, as the readiness link above; the confirmation page is served `private, no-store` because it shows the browser's readiness link. |
| Booking handoff (`/s/[shopSlug]/trips/[id]?handoff=[token]`) | Derived, expiring, revocable **and single-use** row in `booking_capabilities` (`purpose = 'handoff'`; minted, read and consumed by `src/features/bookings/booking-handoff/store.ts`, [ADR 20260906-before-you-ask](../architecture/decisions/20260906-before-you-ask.md) decision 3) | Yes — call `revokeBookingCapabilities(db, { shopId, bookingId, purpose: "handoff" })`. But rotation is nearly moot here, because two bounds get there first. It lives **ten minutes** (`HANDOFF_TTL_MS`, `src/features/bookings/booking-handoff/rules.ts`), and it is **single-use**: `consumeBookingHandoff` stamps `revoked_at` on the token the booking page just read, idempotently, so a URL someone forwarded is usually already dead in the hand. A cancelled booking's or called-off trip's handoffs fail closed inside `verifyBookingCapability` like every other purpose, and a handoff link is never reused: each send is a fresh row. **What an exposed one buys is more than the folded facts** — `readKnownDiver` returns the lead diver's `fullName`, `email` and `phone`, and the booking form prefills them, so treat this as an identity disclosure and not only a convenience panel. The lead's own phone is deliberately in that payload (the form field is the door to change it); the emergency contact's never is. Nothing on `NEVER_HANDED_OFF` folds in at any depth — no medical answers, no date of birth, no emergency-contact phone (the contact's *name* only), no identifier, no party size or capacity — and `src/features/bookings/booking-handoff/rules.test.ts` walks the fold's output to hold that. Unlike `/ready` and `/claim`, **a dead handoff names nobody**: every refusal returns the same `null` and the page renders the cold form it ships, so there is no shop attribution here even while the dead row is still kept. Telemetry: `?handoff=` is on `CAPABILITY_QUERY_PARAMS`, pinned by that same test. |
| Course-forms link (`/ready/[token]/forms`) | Expiring, revocable row in `booking_capabilities` (`purpose = 'course_forms'`; issued by `issueBookingCapability` in `src/db/bookings/booking-capabilities.ts`, [ADR 20261008-course-forms](../architecture/decisions/20261008-course-forms.md)), its URL derived from the row | Yes — call `revokeBookingCapabilities(db, { shopId, bookingId, purpose: "course_forms" })`; a cancelled booking's or called-off trip's links fail closed in `verifyBookingCapability` as every purpose does, and erasure revokes it with the rest. It is what staff copy or send when the release is signed and the course's forms are not, so it is built to be handed over: it opens the forms page and signs there (`verifyCourseFormsLink`), and **every other `/ready` door refuses it** — the prep page and every action on it verify `purpose = 'readiness'` only, so a forms link pasted into a chat cannot read or change the diver's trip prep. An exposed one lets its holder read the course's owed forms and sign one *as the student*, which still has to pass the student's own typed name, so treat it like a waiver link. **A live one is reused, not reissued** (the waiver link's rule, ADR 20260820-waiver-links-are-reused-not-reissued): a second send re-derives the same URL from the live row, so a staffer who emails and then copies hands over one credential, not two. A dead one names its shop on the forms page (`staleBookingCapabilityForToken`, `{ shopId }` only), the same attribution as `/ready`'s, until the row is pruned ([after the prune](#after-the-prune-a-dead-link-names-no-shop)). |
| Recap link (`/recap/[token]`) | Signed token, no stored row (`src/lib/after-the-dive/recap-links.ts`); it signs the booking's `recap_link_epoch` and opens only through `openRecapLink` (`src/db/after-the-dive/recap-links.ts`) while the booking still holds that epoch (issue #3982) | Per booking: bumping `bookings.recap_link_epoch` kills every recap link to that booking, and a change to the diver's email or phone bumps it on all their bookings (`retireRecapLinks`), so a link mailed to a mistyped address dies with the correction. There is no per-link revoke. It also dies on its own: every payload carries its own issued-at and stops verifying past `RECAP_TOKEN_MAX_AGE_MS` (180 days), so an exposed recap link is bounded rather than valid for the life of the booking id. **Deliberately no self-serve rescue**, unlike the waiver and readiness links (issue #850). Those reissue a *stored* capability, so the act is bounded by rows that already exist and by a live-link guard. A recap token has no row: "send me a fresh one" would mean minting a new signed token for a booking on the say-so of an expired one, with nothing to check it against and no way to revoke what it produced. A diver who needs their recap again asks the shop, which is a person deciding. **A dead recap link names that shop** and hands over its published contact details, as of issue #1119 — the booking tier of ADR 20260827-first-light decision 3, which the other three booking tokens were already in. What the page acts on is a *verified* signature, so a forged token still reaches the bare notice that names nobody; the split lives in `getRecapPageState` (`src/features/after-the-dive/recap/store.ts`) rather than in the page, so no branch there can widen it. |
| Verify-email link (`/verify/[token]`) | Hashed, expiring, one-time row in `capabilities` naming the account and no shop (`purpose = 'email_verification'`, `user_account_id`; see `src/db/accounts/account-tokens.ts`, [ADR 20260725-account-lifecycle-emails](../architecture/decisions/20260725-account-lifecycle-emails.md), [ADR 20261105-capabilities-shop-id-nullable](../architecture/decisions/20261105-capabilities-shop-id-nullable.md)) | Low stakes if exposed (it only confirms an address). Reissuing (a fresh onboarding send) leaves the old token working until it is used or expires after 3 days; set `revoked_at` on a row to kill it. |
| Email sign-in link (`/email-sign-in/[token]`) | Hashed, fifteen-minute, once-use `magic_sign_in` account capability with verified-address HMAC binding | Yes — a resend leaves the older link working until used or expired, account-token withdrawal revokes, and consumption rechecks active verified non-demo staff status. GET never consumes; POST preserves second factor requirements. |
| Diver sign-in link and session (`/diver-sign-in/[token]`, cookie `diveday_diver`) | Hashed rows in `capabilities`, each naming a person in one shop: `diver_sign_in` (fifteen minutes, spent once) and `diver_session` (reusable, 180 days, HttpOnly, SameSite=Lax cookie scoped to `/s/<slug>`); `src/db/accounts/diver-sign-in.ts`, [ADR 20261125-diver-sign-in](../architecture/decisions/20261125-diver-sign-in.md) | Yes — an exposed sign-in link or session cookie reads and edits that diver's own profile at that shop and can spend their trip credit on their own seat, nothing wider and never `/shop/**`. Sign out revokes the session; a delete or merge leaves both opening nothing, and erasure deletes them. To kill every outstanding one for a person: `update capabilities set revoked_at = now() where purpose in ('diver_sign_in', 'diver_session') and person_id = '<person id>' and revoked_at is null`. The landing page never spends the link on GET; a bad link redirects to the shop's sign-in page with no detail. |
| Password-reset link (`/reset-password/[token]`) | Hashed, expiring, one-time row in `capabilities` (`purpose = 'password_reset'`; same table/module) | Yes — a new reset request for the same account leaves any outstanding one working, so a person who asked twice can open either email; finishing a reset revokes the account's other outstanding reset links (`revoked_at`), and a used or expired (24 hours) token stops verifying immediately either way; consuming one also refuses while the account is disabled. To kill every outstanding one at once: `update capabilities set revoked_at = now() where purpose = 'password_reset' and used_at is null and revoked_at is null`. |
| Staff-invite link (`/invite/[token]`) | Hashed, expiring, one-time row in `capabilities` (`purpose = 'invite'`; same table/module, [ADR 20260726-staff-invite-accounts](../architecture/decisions/20260726-staff-invite-accounts.md)) | Yes — and treat it as high stakes: an unconsumed invite token creates a *staff* account, so an exposed one is an account-takeover-equivalent path, not a low-stakes confirmation like email verification. Reissuing the invite leaves the outstanding token working; accepting either one activates the account, after which no invite token spends, and each expires after 30 days (`INVITE_TTL_MS`, `src/lib/accounts/account-tokens.ts`). |
| Setup link (`/onboard?setup=[token]`) | Hashed, expiring (14 days), one-time row in `capabilities` naming its set-up request and no shop (`purpose = 'shop_setup'`, `setup_request_id`; `src/features/shop-setup/setup-links.ts`, [ADR 20261009-single-use-setup-links](../architecture/decisions/20261009-single-use-setup-links.md), [ADR 20261105-capabilities-shop-id-nullable](../architecture/decisions/20261105-capabilities-shop-id-nullable.md)) | Yes — treat it as high stakes while unspent: it opens the sign-up form and creates a shop with an owner login. The shop's own transaction spends it, so it opens one shop; a forwarded copy opens nothing after that, and a bounce carries it in an HttpOnly cookie scoped to `/onboard`, never a URL. To kill one: `update capabilities set revoked_at = now() where purpose = 'shop_setup' and used_at is null and setup_request_id = '<request id>'`; deleting the request (`deleteSetupRequestsByEmail`) takes its link with it. |
| Shop contact-address confirmation (`/confirm-contact/[token]`) | Hashed, expiring (3 days), one-time row in `shop_contact_email_confirmation_tokens` (`src/features/shop-setup/shop-contact-email.ts`, issue #1288) | Yes — changing the contact address leaves every outstanding token opening nothing (the claim below), and a used or expired one stops verifying either way. A resend adds a token and leaves the earlier ones working, since the person may be opening one (`.claude/rules/ux-over-hardening.md`). Narrow, but not nothing: the capability is "vouch for this address", so an exposed one lets its holder confirm a mailbox they never received mail at, which is the whole thing the link exists to make provable. Two guards behind it if one leaks: the claim re-checks that the shop's contact address is *still* the one the link was sent to, so a token cannot be spent on an address typed afterwards, and the confirming write repeats that predicate under a `FOR UPDATE` on the shop row so a concurrent save cannot slip a different address between the check and the stamp. |
| Shore-contact confirmation (`/confirm-contact/[token]`) | Hashed, expiring (7 days), one-time row in `capabilities` (`purpose = 'shore_alert_confirm'`, `sent_to` the address; `src/features/safety/shore-alert-tokens.ts`, H-20261014-stale-roll-call-recipients, issue #3721) | Yes — changing the shore address leaves every outstanding link opening nothing, and a spent, revoked or expired row stops opening either way; a resend adds a link and leaves the earlier ones working. An exposed link lets its holder confirm an inbox for the roll-call alert they never received mail at; the claim re-checks, under a lock on the shop row, that the shop still names the address the link was sent to. To kill every outstanding one at once: `update capabilities set revoked_at = now() where purpose = 'shore_alert_confirm' and used_at is null and revoked_at is null`. |
| Staff calendar feed (`/calendar/[token]`) | Hashed, **non-expiring**, revocable, reusable row in `capabilities` (`purpose = 'calendar_assignments'` or `'calendar_shop_trips'`, `person_id` the staffer; `src/features/crew-and-boats/calendar-sync/feed-store.ts`, [ADR 20260730-calendar-feed-subscriptions](../architecture/decisions/20260730-calendar-feed-subscriptions.md), [ADR 20261105-capabilities-shop-id-nullable](../architecture/decisions/20261105-capabilities-shop-id-nullable.md)) | Yes — call `revokeCalendarFeeds` (sets `revoked_at`; or `update capabilities set revoked_at = now() where purpose in ('calendar_assignments', 'calendar_shop_trips') and person_id = '<id>' and revoked_at is null`), or rotate from the staff UI at `shop/[shopSlug]/me/calendar`, which revokes the old row and issues a new one in the same step. `verifyCalendarFeed` re-derives access on **every** poll — an unknown token, a revoked row, and a person who has since lost their staff role all return the same 404, and `removeStaffMember` revokes the leaver's feeds in its own transaction. This is the longest-lived credential of the set by design: no expiry, because a feed that died after 60 days would silently stop updating a captain's calendar. Rotation is the mitigation, so rotate rather than wait it out. |
| Email-unsubscribe link (`/unsubscribe/[token]`) | Hashed, **non-expiring, non-revocable** row in `capabilities`, under one of two purposes: `interest_unsubscribe` (one last-minute-list interest) and `courtesy_email_unsubscribe` (one person's courtesy email). Minted by `issueCapability` and read only by `verifyCapability` (`src/db/accounts/capabilities.ts`), whose predicate carries the purpose, so a token of one purpose never resolves as the other; the policy for both is one record each in `CAPABILITY_POLICY` (`src/lib/accounts/capabilities.ts`, issue #2710). The table has no `expires_at` or `revoked_at` column yet | No. Lowest stakes of the set — the capability is "stop sending this address these emails", and the page reveals only the shop's name — but it is also the only one with no expiry *and* no revocation, so an exposed one works forever. Its redaction, once the one gap in `redactCapabilityUrl`, is now covered and pinned; see [the gap the redaction itself still has](#the-gap-the-redaction-itself-still-has) for what is left. |
| Dock Board (`/board/[token]`) | Hashed, **non-expiring**, revocable, reusable row in `capabilities` (`purpose = 'dock_board'`, `person_id` the staffer who made it, one live per shop; `src/features/boarding/dock-board/store.ts`) | Yes: Settings → Dock Board, where Make a new link revokes the old row and Turn off deletes it; or `update capabilities set revoked_at = now() where purpose = 'dock_board' and shop_id = '<id>' and revoked_at is null`. The page shows today's departures with first names, last initials and one ready mark per person, never a reason; a leaked link shows that much until it is replaced. |
| Group list, the leader's page (`/group/[token]`) | Hashed, expiring (30 days after the trip), reusable platform row in `capabilities` (`purpose = 'group_leader'`, `group_list_id`, no shop; `src/features/groups/group-list/links.ts`) | Yes: it manages the list, sends it to a boat and deletes it. To kill one: `update capabilities set revoked_at = now() where purpose = 'group_leader' and group_list_id = '<id>'`; deleting the list takes every link with it. |
| Group list, the shared diver link (`/join/[token]`) | Hashed, expiring with the list, reusable platform row (`purpose = 'group_join'`, `group_list_id`). The token is derived from the list id by HMAC so the leader's page can show it again | Low stakes by design: it is meant to be passed round a club. It shows the trip and the leader, never another diver, and an address that already has answers opens only from that diver's inbox. Deleting the list kills it. |
| Group list, a diver's answers (`/answers/[token]`) | Hashed, expiring with the list, reusable platform row (`purpose = 'group_diver'`, `group_list_diver_id`) | Yes: it reads and edits one diver's card, sizes and emergency contact. `update capabilities set revoked_at = now() where purpose = 'group_diver' and group_list_diver_id = '<id>'`. |
| Group list, the boat's list (`/boat-list/[token]`) | Hashed, expiring 14 days after the trip, reusable platform row (`purpose = 'group_boat'`, `group_list_id`) | Yes: every diver's answers and emergency contacts, printable and as a CSV. `update capabilities set revoked_at = now() where purpose = 'group_boat' and group_list_id = '<id>'`; deleting the list kills it. |
| Boat tag (`/b/[token]`) | **Derived**, never stored: the boat id plus a truncated HMAC under a key derived from `AUTH_SECRET` (`src/features/crew-and-boats/boat-tag/token.ts`) | Not per boat. It grants nothing on its own: the page opens a departure only for a signed-in staff member of the boat's own shop, and shows anyone else the closed door. Rotating `AUTH_SECRET` reissues every tag (and signs every staffer out). |
| Group seat picker (`/claim/[token]/group`) | Derived, expiring reusable row in `booking_capabilities`, `purpose = 'group_claim'`, bound to the organizer’s booking. It reveals only the public trip and names on still-unclaimed companion seats, plus their existing single-seat claim links; it cannot open organizer readiness. | Yes — normal booking-capability revocation and expiry apply; a canceled organizer or departed trip stops resolving. Individual claims consume the existing `claim` capability and remove the seat from the picker. The existing `/claim` redaction covers this child route. |
| Hidden-course preview (`/s/[shopSlug]/courses/[slug]?preview=[token]`) | Stateless signed token, no stored row (`src/features/training/course-preview-gate.ts`, issue #1735) — the recap link's shape, HKDF over `AUTH_SECRET` under its own purpose so it verifies as nothing else and nothing else verifies as one | Not individually — there is no row to revoke. It dies on its own at **ten minutes** (`COURSE_PREVIEW_TTL_MS`), and it is minted only on the tap, by a route that has just proved the caller is that shop's live staff (`shop/[shopSlug]/courses/[slug]/preview`), so it is never rendered into a page and never sits in a screenshot. **It is the least of this set by a distance, and the row is here to say why rather than to promise a lever.** It is not an authorisation and cannot be made into one: possession gets a reader past the edge's refusal and no further, because the public course page's own `isLiveShopStaff` is live, per-shop, and still the only gate (`src/app/s/[shopSlug]/courses/[slug]/page.tsx`). A stranger holding a valid token reads the same `notFound()` they read without one. What it *does* carry is one fact — **this shop is holding a draft at this slug** — which is the entire disclosure the capability exists to prevent, so `preview` is on `CAPABILITY_QUERY_PARAMS` and `course-preview-gate.test.ts` imports the constant to hold the two together. Scope is the shop slug and the course slug the route resolved, both inside the signature, so one draft's link opens no other draft and no other shop. If one is known to be out and the ten minutes matter, there is nothing to revoke: publish the course or leave it, and it is moot either way. |

**What keeps this table complete.** Its coverage is keyed on three lists at
once — `CAPABILITY_ROUTE_PREFIXES`, `CAPABILITY_QUERY_PARAMS` and the
`booking_capability_purpose` enum (`src/db/schema/bookings.ts`) — never on the
purpose list alone. A sweep that checks only the purposes re-creates the same
omission one table over, because the rows above also cover `waiver_records`,
`shop_contact_email_confirmation_tokens`, every `capabilities` purpose and the stateless signed
shape. `src/app/observability.routes.test.ts` holds it: `CAPABILITY_ROUTE_PREFIXES` must
match the `[token]` directories on disk, every capability page must sit in the `(token)` group
under its `error.tsx`, and every member of the three lists must be named in this file as its
own word. It asks only for a *mention*, anywhere here, because `?gate=` belongs in prose rather
than in the table — so a new capability's author still decides which of the two theirs needs.

For a leaked recap link, the only current mitigations are confirming the
redaction above stops further leakage, waiting out the 180 days, and — for a
credible active-abuse case — rotating the **signing key**. Read that last one
carefully before reaching for it: the key is `RECAP_LINK_SECRET` when that
variable is set on the deployment, and only otherwise an HKDF derivation over
`AUTH_SECRET` (`recapSecret`, `src/lib/after-the-dive/recap-links.ts`). Rotating `AUTH_SECRET`
on a deployment that sets `RECAP_LINK_SECRET` invalidates **no** recap link at
all, while still signing out every staff member — check which one is set first.
Either way it is a blunt, shop-wide instrument rather than a scoped revocation,
and it does **not** touch `booking_capabilities` rows.

### After the prune, a dead link names no shop

A dead `/ready`, `/claim` or course-forms (`/ready/[token]/forms`) link names the shop that issued
it until its `booking_capabilities` row is pruned, 90 days past the row's `expires_at`
(`RETENTION_DAYS` in `src/features/records/retention/rules.ts`, H-20260916-far-deletion-promise-reach, issue #1726). After that the token resolves to no
row, and the page shows its plain notice, which names no shop. That is expected: a report that an
old link "just says it's invalid" and names nobody is this, not a bug.

## Advertising and analytics tags: the one rule

**No third-party advertising, conversion, or analytics tag may be added outside
`src/app/observability-client.tsx`.** Not in `layout.tsx`, not with
`next/script`, not in a `<head>` block, not "just for a week to test it".

One third-party Meta script is deliberately in the tree and is **not** covered by
this rule: `connect.facebook.net/en_US/sdk.js`, loaded by
`settings/whatsapp/EmbeddedSignupButton.tsx` so a shop can connect its own
WhatsApp sender. It is a functional SDK, not a tag — it initialises no `fbq`, it
mounts on one staff-only `/shop/**` route no diver reaches, and no capability URL
exists in that navigation. It is a precedent for nothing here. Any *other* Meta,
Google, LinkedIn or Bing script is the thing this rule refuses.

The reason this needs saying out loud, when the rest of this runbook already
explains the redaction seam: the standard installation instructions for **every**
advertising platform are a `<script>` in the document head, and they are correct
for every normal site. `gtag.js` sends `page_location` on every pageview by
default. So does the Meta pixel, the LinkedIn Insight tag and Bing UET. On this
site those page locations include `/waivers/[token]`, `/ready/[token]`,
`/recap/[token]`, `/claim/[token]` and `/calendar/[token]` — URLs that **are** the
credential, most of them attached to signed waivers and medical evidence. And,
easiest of all to miss because it is not path-shaped:
`/s/<shopSlug>/trips/<id>?booking=<token>`, which **is** the booking
confirmation, i.e. the single page a conversion tag is most likely to be put on.
"Tokened route" in this section means anything in `CAPABILITY_ROUTE_PREFIXES`
**or** carrying a `CAPABILITY_QUERY_PARAMS` value (`src/app/observability.ts`) —
read that file, do not work from this list. A session told "turn on
conversion tracking" that follows Google's own setup wizard ships live capability
URLs to Google or Meta on every visit, and the guardrail it walked past is one
comment in a file it never opened.

Nothing is broken today: there is no ad pixel in the tree, and the
[paid-acquisition assessment](../product/archive/assessments/paid-acquisition-assessment.md)
recommends `$0` of ad spend until a design partner exists. This section exists so
the answer stays safe if that changes.

### If a conversion tag is ever genuinely wanted

In order of preference:

1. **Import conversions offline.** `src/lib/platform/analytics.ts` already measures both
   marketing conversions server-side (`demo_entered`, `setup_requested`) with a
   funnel tag per surface, and `src/lib/reports/funnel.ts` registers the vocabulary. That
   is a better instrument than a browser pixel — it cannot be blocked and cannot
   be double-counted — and every ad platform accepts an offline conversion
   import. At the click volumes the assessment projects, this is almost certainly
   the whole answer. Import the **funnel** events only, and read the warning
   under "the seam is a direction, not a file" below before wiring anything: the
   server SDK composes its own page URL, so `trackEvent` is not itself
   token-safe on a capability route.
2. **If a browser tag is unavoidable, it mounts through `Observability` and it
   never sends a URL it composed itself.** "Excluded on tokened routes" cannot be
   a conditional mount: the tag is already loaded from an earlier page in the
   same client session, and its automatic pageview fires on the History
   transition into `/waivers/<token>` whether or not the component rendered.
   Concretely that means initialising with automatic pageviews **off**
   (`gtag('config', ID, { send_page_view: false })`, `fbq` with no `PageView`),
   sending every pageview by hand through `redactCapabilityUrl`, and returning
   early — no event at all — on a tokened route. Redaction is the right treatment
   for a URL that merely happens to contain an id; a bearer-token page should not
   appear in an advertising platform's event stream in any form.

**The referrer chain is the exclusion's blind spot.** Keeping a tag off a tokened
route does not stop the token reaching the platform, because the *next* page
carries it: `document.referrer` / `page_referrer` is a default field on `gtag.js`
and the Meta pixel. Path-shaped capability routes are protected by
`Referrer-Policy: no-referrer` (`src/features/platform/security-headers.ts`, whose list is now
derived from the redaction seam's rather than re-typed — it was one route short
until 2026-08-14, leaving `/claim/<token>` handing its own token to the next
page). The `?booking=<token>` confirm URL is **not** protected that way and
cannot be, since it lives on an ordinary public route: any tag anywhere on this
site must strip or suppress the referrer field.

### Remarketing is a separate and worse thing

Building a retargeting audience from visitors to `/waivers/[token]` means
building an advertising audience out of **people who signed a medical form**, and
handing the fact of their membership to the ad platform. That is not a URL leak
with a redaction fix; the audience itself is the disclosure.

**So the rule is about the population, not the route** — a route-shaped rule is
satisfied by an audience keyed on an *event* instead, which reaches the same
people. Refused outright, by any mechanism — pixel, tag manager, server-side
conversions API, offline import, or hashed-email upload:

- any audience, custom audience, lookalike or seed list whose membership is
  derived from a tokened route;
- any audience or conversion keyed on a **diver** event (`waiver_signed`,
  `seat_claimed`, `booking_cancelled`, `checkout_abandoned`, a review
  submission) rather than a marketing-funnel event;
- any upload of a diver's contact detail, hashed or not, to an advertising
  platform.

The offline import recommended above is safe **only** because `demo_entered` and
`setup_requested` are shop-owner funnel events with no diver in them. That is the
boundary rather than an accident: the importable set is exactly
`src/lib/reports/funnel.ts`'s vocabulary, and extending an import to a diver event turns
the recommended option into the refused one.

### The seam is a direction, not a file

`observability-client.tsx` is where **browser** telemetry mounts. It has no
authority over anything sent server to server, and reading the rule above as
"one file is the boundary" is how the next leak gets built.

That was not hypothetical. A security review of this section on 2026-08-14 found a live one:
`trackEvent` (`src/lib/platform/analytics.ts`) calls `@vercel/analytics/server`, whose `track` composes the
event's page URL **itself** — from Vercel's request context, falling back to the `Referer` header —
with no parameter a caller can pass a redacted value through. `trackEvent` runs while rendering
`/waivers/[token]` (`waiver_signed`), from `/ready/[token]`'s actions, and from `/claim/[token]`'s
seat-claim path, so those raw capability URLs were reaching Vercel Analytics in the clear.

It is closed, and since 2026-08-27 it is closed through a **supported hook rather than an
undocumented global**. `trackEvent` (`src/lib/platform/analytics.ts`) passes the SDK a `beforeSend` that runs
the page URL through the same `redactCapabilityUrl` the browser SDKs use, and returns `null` —
withholding the event entirely — if it ever cannot. That option does not exist in any published
`@vercel/analytics`: it is `patches/@vercel__analytics@2.0.1.patch`, carrying
[vercel/analytics#208](https://github.com/vercel/analytics/pull/208) verbatim until it is released
(issue #622).

What it replaced was a delegating shim over `globalThis[Symbol.for("@vercel/request-context")]`,
which depended on three undocumented details of Vercel's runtime — the symbol, the `{ get(): { url } }`
shape, and the writability of the slot. The last of those cost a day of thrown errors and one 504
before anyone noticed, found in a log drain rather than by a check. That is the argument for the
patch over the shim: a wrong guess about the SDK's *own* source fails when the patch stops applying,
which is an install-time error, where a wrong guess about the runtime's private globals fails
silently by quietly resuming the leak.

Three consequences worth carrying forward:

- **The definition of a capability URL lives in `src/lib/platform/capability-urls.ts`**, re-exported by
  `src/app/observability.ts`. Both halves of the app redact through one function, which is the only
  way they can be relied on to agree. `src/lib` may not import `src/app`, which is why it lives there.
- **The hook covers more than the shim did.** The shim edited `requestContext.url`; `beforeSend`
  receives whatever the SDK actually resolved, which includes the `Referer` fallback the shim could
  not reach.
- **The patch is pinned to `@vercel/analytics@2.0.1` on purpose.** Bumping the dependency makes the
  patch key stop matching and `pnpm install` say so, which is the intended alarm: whoever bumps it
  checks whether the release carries `beforeSend` natively, and if it does, deletes the patch and
  changes nothing else. `src/lib/platform/analytics.test.ts` proves the redaction against the hook's contract
  rather than against the SDK's source, so it keeps working either way.

The rule that follows, and the one to apply to the next such sender: **any server-to-server
transmission to a third party must either omit the request URL or redact it before it leaves**,
because unlike a browser SDK it will not come with a `beforeSend` to add afterwards. That covers a Meta
Conversions API call, Google Enhanced Conversions, and any offline-import job.

### Why there is no check script for this

Considered and deliberately declined (2026-08-14, product owner). A
`scripts/check-*.mjs` refusing `googletagmanager.com`, `connect.facebook.net`,
`snap.licdn.com` and `bat.bing.com` literals outside `src/app/observability*`
would be cheap and would match the shape of the clock and Intl-cache guards. But
those two exist because their invariant regressed repeatedly under real editing
pressure; this one has **zero** instances and no scheduled ad spend, so a guard
would be machinery protecting a thing nobody is doing yet. The rule lives here
instead. If a pixel is ever approved, add the guard in the same change — at that
point there *is* editing pressure, and the failure it prevents is silent.

## What redaction cannot reach: the platform's access logs

Everything above happens **inside this application's process**. Every consumer calls
`redactCapabilityUrl`, and each one edits an event *this app composes* before it leaves:

| Consumer | Where |
| --- | --- |
| Vercel Analytics, Vercel Speed Insights | `beforeSend` hooks in `src/app/observability-client.tsx` |
| Sentry (server and browser) | `beforeSend`/`beforeBreadcrumb` via `redactEvent`/`redactBreadcrumb`, wired in `src/instrumentation.ts` and `src/instrumentation-client.ts` |
| CloudWatch RUM page views | `src/app/rum-client.tsx`. RUM's own automatic page-view recorder is switched off precisely so this is the only path a URL takes to it (ADR 20260806-cloudwatch-rum-and-vitals) |
| The Core Web Vitals beacon | `src/app/web-vitals-client.tsx` on the way out, and again in `src/app/api/vitals/route.ts` on the way in. The server-side copy is the one that counts: a hand-rolled POST bypasses the browser entirely, and the route is what writes to a log group |

All five mount through the one component (`observability-client.tsx`) for the same reason the list
is short: a telemetry client added anywhere else would not be covered.

Vercel's own request logging is not one of those events. The platform records
the request line it routed — method, full path, query string, status — as part
of serving it, before any of this repo's code is entered and regardless of
whether that code runs at all. A 404, a build-time redirect, a request the
function never saw: all logged, none of them ours to filter. There is no
`beforeSend` for it, no allowlist, no header. **Nothing that can be written in
this repository changes what those logs contain**, which is why this is a
residual to be managed rather than a bug to be fixed.

So the raw capability URL — `/waivers/<token>`, `/ready/<token>`,
`/claim/<token>`, `/calendar/<token>`, `?booking=<token>`, all of them — is
retained there in full, for as long as that store retains anything.

### What is actually exposed, and to whom

**Who can read it.** Everyone with access to the Vercel project's
logs/observability views, which today is every member of the Vercel team the
project belongs to — the same trust boundary as the production database, not a
public one. Nothing in this repository or in the
[manual-actions registry](manual-actions.md) configures a log drain, so by
default nothing forwards these lines onward — but a drain is a dashboard
setting with no diff, so confirm rather than assume. The app's own structured
`log()` output (`src/lib/platform/log.ts`) writes over `console.*` and lands in the same
store, which is why that module is careful never to log a key or a token
itself. Adding a drain would copy raw capability URLs into whatever it points
at, with that system's retention and that system's access list — see
[the decision this needs](#the-part-that-is-not-engineerings-to-decide).

**For how long.** A fixed, plan-dependent window that this repo does not pin
and must not restate as a number: read the current figure off the project's
observability/log settings when you need it. What matters operationally is the
shape — it is short, it rolls off on its own, and once it has, there is nothing
left to audit for that period (the same property the analytics audit above
relies on).

**What someone who found a token there could do.** Exactly what the
rotate/revoke table says that capability grants — the log gives no extra power,
only the token. Worst first: `/invite/<token>` mints a **staff** account, which
is account-takeover-equivalent; `/reset-password/<token>` takes over a staff
account within its 1-hour window; `/calendar/<token>` replays the shop's whole
schedule indefinitely and never expires (only the far lower-stakes unsubscribe
link shares that property); `/claim/<token>` re-points one unclaimed seat's
identity;
`/waivers/<token>` reaches one diver's medical answers; `/ready/<token>` and the
confirm token reach one booking's prep state and can self-cancel it;
`/recap/<token>` reaches one booking's recap.

A **completed** waiver link can still render its signed receipt and, when needed,
the physician referral. It no longer issues readiness access: that requires a
separate readiness link. A signer who came from readiness may return through the
already-held link in the path-scoped cookie, after its purpose, booking, shop,
expiry and revocation are verified again. Treat a leaked waiver token as sensitive
even after signing because it can still reach its waiver's own information.

### Auditing the access logs

Different store, different window, same rotate/revoke table at the end of it.

1. Open the project in the Vercel dashboard → **Observability** / **Logs**, and
   set the range to the whole retained window rather than the default view.
2. Filter on `waivers/`, `ready/`, `recap/`, `verify/`, `reset-password/`,
   `invite/`, `claim/`, `calendar/` and `unsubscribe/` as **path**
   prefixes, and
   separately on `booking=` for the query-parameter shape. Unlike Analytics,
   nothing here is templated, so *every* matching row carries a real token —
   the question is which ones, not whether.
3. Treat the result as a credential list, not a report: do not export it, do not
   paste an excerpt into a ticket or a PR, and do not screenshot it. Note the
   affected bookings/accounts and rotate per the table above.
4. This audit is only ever worth running for a concrete reason — a suspected
   account compromise, a departing team member, a drain that was configured and
   should not have been. Running it speculatively puts more eyes on the tokens
   than leaving it alone does.

### The compensating controls, and exactly how far each goes

Stated precisely, because an overstated control is worse than an admitted gap.

- **Nothing plaintext is stored anywhere else.** Every capability above is held
  as a hash (`hashBearerToken`, `src/lib/accounts/bearer-tokens.ts`; `capabilities`,
  `waiver_records`, `booking_capabilities`), and the recap
  token is stateless and stored nowhere at all. The access log is therefore one
  of only two places a raw token exists — the other being the diver's own inbox
  or phone.
- **Every capability is purpose-bound and single-subject.** A `booking_capabilities`
  row verifies only against the purpose it was minted for (`verifyBookingCapability`),
  recap tokens are domain-separated from readiness by a purpose prefix folded
  into the signature, and a claim link can only ever re-point its own seat.
  There is no token in this system that widens to a second booking, a second
  diver, or a second shop.
- **Most of them expire, and the windows are short where the stakes are high.**
  Password reset 24 hours, email verification 3 days, staff invite 30 days (#4065)
  (`src/lib/accounts/account-tokens.ts`); waiver link 7 days (`WAIVER_LINK_TTL_MS`,
  `src/lib/waivers/waivers.ts`); recap 180 days (`RECAP_TOKEN_MAX_AGE_MS`). Booking
  capabilities are anchored to the **trip**, not to issuance — `tripEndsAt` plus
  a 30-day grace, floored at 24 hours and capped at two years
  (`capabilityExpiryFor`, `src/lib/bookings/booking-capabilities.ts`) — so a
  season-ahead booking's readiness link outlives the log window by design.
  **Two do not expire at all:** the staff calendar feed and the unsubscribe
  links.
- **Single-use, but only where it says so.** The three account-token
  purposes are genuinely one-time (`consumeAccountToken`), and a successful seat
  claim revokes *every* capability on that booking, so a claim link is one-shot
  in effect. A completed waiver token can still open its own receipt, and
  readiness, confirm, recap and
  calendar tokens are replayable by design.
- **Revocation exists for most of it, and is the real mitigation.**
  `revokeBookingCapabilities` for readiness/claim/confirm, setting `revoked_at`
  on a waiver link's row, `withdrawAccountTokens` or a finished reset for account tokens, `revokeCalendarFeeds` (or rotate from
  `shop/[shopSlug]/me/calendar`) for the feed. Cancelling a booking or a
  trip fails its outstanding links closed automatically. **Recap and unsubscribe
  have no revocation at all.**
- **A dead readiness or claim link still names its shop.** Deliberate for
  `/ready` since issue #801 and for `/claim` since ADR 20260827-first-light,
  decision 3 wrote the dead-link law's two tiers down: both are links a diver is
  *sent*, so reaching a dead one is the ordinary case, and "ask your dive shop"
  without saying which shop is a dead end. What it discloses is the shop's own
  published name and contact details, to a bearer who had to be given the token,
  and the resolvers (`staleBookingCapabilityForToken`, and `getClaimPageState`
  in `src/features/bookings/seat-claims/store.ts`, whose return type carries four shop columns and no
  booking) read nothing else. It is **not** bounded by revocation or expiry;
  it ends only when the row is pruned
  ([after the prune](#after-the-prune-a-dead-link-names-no-shop)), so assess an
  exposed URL as naming its shop until then. The
  claim link makes that reach further than the readiness one in practice: a
  claim is revoked the instant the seat is taken, so *every* spent claim URL
  names its shop for that whole stretch. A token that resolves to no
  capability row at all still names nobody, on either page.
- **A leaked token buys only what it grants.** None of these is a session:
  `/shop/**` stays staff-only end to end, and a booking capability reaches one
  booking. The two that *are* account-shaped — invite and password reset — are
  the two with the shortest windows and the one-time semantics, which is not a
  coincidence.
- **Rate limiting bounds guessing, not replay.** `capabilityAction` (60/hour per
  IP) is spent *before* the token is verified, so it throttles brute force —
  see [rate-limiting-runbook.md](rate-limiting-runbook.md). It does nothing
  about a single valid token replayed once.

### The gap the redaction itself still has

**The redaction gap this section recorded is closed.** `"unsubscribe"` is on
`CAPABILITY_ROUTE_PREFIXES` (`src/lib/platform/capability-urls.ts`) and the redaction is
pinned by a case in `src/app/observability.test.ts`, whose own doc comment calls
itself "the guard that would have caught `/unsubscribe/[token]`". So the raw
token no longer reaches Analytics, Speed Insights or Sentry.

What is still true is the storage, and it is why the row above answers "No":
two token kinds share the route (a last-minute-list entry's opt-out and a
person's courtesy-email opt-out) and neither table carries an `expires_at` or a
`revoked_at`, so an exposed one works forever. The access-log residual every
other capability shares is also unchanged.

The heading stays, and so does the lesson under it, because a list that
silently omits an entry is how the `confirm` token stayed unprotected through
the first CR-001 fix — and that is precisely what happened twice more while
this section sat here saying it. `handoff`, `shelf` and `gift` were all live
and missing from the table below (issue #1730). The sweep rule under that table
is the answer to the *next* one.

### What would remove the residual, and why none of it has been done

- **Exchange the URL token for a cookie on first GET.** `/waivers/<token>` 302s
  to a token-less path and sets an HttpOnly, path-scoped, short-lived cookie.
  This is the strongest option and still does not remove the residual — the
  redeeming GET is itself logged with the token in it. It narrows exposure from
  "the whole retention window, on every visit" to "one line, once", but only if
  the exchange also burns the URL form, which makes every one of these links
  strictly single-use. That is the blocker: the readiness link is *designed* to
  be reopened all week, and a diver who taps a waiver link, gets interrupted at
  the dock, and taps the same SMS again is the ordinary case, not an edge one.
- **Move the token into a fragment (`#token`) or a POST body.** A fragment is
  never sent to the server, so it genuinely cannot be logged — but the page then
  has to be a client shell that reads `location.hash` and posts it, which costs
  these routes their static shell and `export const instant = true`
  ([ADR 20260804-instant-navigation](../architecture/decisions/20260804-instant-navigation.md)),
  and a fragment does not survive a redirect — Stripe's checkout return URL
  carries the `confirm` token back through one. A POST body needs a form, which
  means the link cannot be a link.
- **Shorten the TTLs.** The cheap version of the same benefit, needing no design
  change: a token that has expired by the time anyone reads the log is not a
  credential. It trades directly against the reason `capabilityExpiryFor` is
  anchored to the trip — links that die before the trip they are about were a
  real bug, not a hypothetical one.

None of these is the reason to keep the design. The reason is the property the
whole capability model exists for: **a URL a shop can paste into an SMS, a
WhatsApp message or an email, that works when a diver taps it on a phone at a
dock — no app, no account, no password.** Every alternative above either breaks
re-tapping the same link, breaks arriving via a redirect, or turns the page into
a client-rendered shell. Given the exposure is bounded by a short retention
window inside a trust boundary we already extend to the production database, the
trade has not been worth making. That judgement is recorded here so it can be
revisited deliberately rather than rediscovered.

Whatever changes, note that links already sent are already in inboxes and
already in logs; a redesign narrows the future, never the past.

### The part that is not engineering's to decide

Two questions here are access policy and spend, not code:

1. **Who may hold a Vercel seat with log access, and is that list reviewed?**
   The access log is a store of live bearer credentials for divers' medical
   answers and staff account creation. It is currently governed by whoever is on
   the Vercel team, which no document names.
2. **May a log drain ever be configured, and if so under what redaction?**
   A drain copies raw capability URLs into a third system with its own retention
   and its own access list. This is not theoretical: other runbooks already send
   operators to "the log drain" to read `rate_limit.store_failed`
   ([rate-limiting-runbook.md](rate-limiting-runbook.md#when-the-store-is-failing))
   and `cron_usage.scan_complete` ([manual-actions.md](manual-actions.md)), so
   the pull toward configuring one is already there.

Both belong in the [decision register](../product/human-decisions/README.md#decision-register)
alongside H-20260724-vercel-selected-web-hosting's incident-ownership items, not in this runbook. Until they are
answered, treat the access log as a credential store: same care, same access
list, same reason not to paste an excerpt into a ticket.

### Native departure passes

`/ready/[token]/wallet*` uses the readiness capability and inherits its URL redaction. PassKit
requests use a different, pass-scoped ApplePass token stored only as a hash; it cannot open a
booking. `/api/wallet/**` URLs are replaced with `/api/wallet/[redacted]` before telemetry so
serials and device identifiers do not leak through traces. Handler logs contain codes and pass
ids only; Apple device log bodies are discarded. Erasure revokes downloads and removes device
registrations; an offline downloaded pass cannot be recalled. AUTH_SECRET rotation retains
existing installed-pass authentication until explicit re-add replaces that row and registrations.
