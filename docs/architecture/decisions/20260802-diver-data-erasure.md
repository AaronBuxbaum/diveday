# 20260802-diver-data-erasure — Erase a diver by anonymizing, and re-seal their releases under integrity v2

- **Status:** Accepted 2026-12-20 (Aaron Buxbaum, in session): the erase is built and tested. When a shop may use it on a real diver stays with counsel: H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion and H-20261025-invoice-snapshot-erasure-obligation
- **Date:** 2026-08-02
- **Supersedes in part:** [20260719-crud-archive-semantics](20260719-crud-archive-semantics.md)
  (the diver bullet only — see "Relationship to the archive and retention ADRs")

## Context

`deleteDiver` sets exactly one column, `people.deleted_at`. Nothing else is touched, ever: name,
email, phone, date of birth, emergency contact, dive insurance, agency card numbers, photographs of
card and diver, and every signed medical questionnaire persist indefinitely. There is no erasure
path in the product at all — a diver who asks a shop to delete what it holds about them cannot be
served, and a shop with a GDPR/CCPA obligation has nothing to point at. This is finding **DATA-H1**.

Two constraints pull against each other:

1. A signed release is **immutable legal evidence**
   ([20260718-waiver-signature-retention](20260718-waiver-signature-retention.md),
   [20260721-waiver-sign-once](20260721-waiver-sign-once.md), whose retention model "must not be
   weakened"). Deleting the record destroys the shop's proof that a diver accepted the release.
2. `waiverIntegrityMetadata` (`src/lib/waivers/waiver-integrity.ts`) HMACs a field set that **includes
   `signedName` and `medicalAnswers`**. So stripping the medical answers flips
   `verifyWaiverIntegrity` from `valid` to `invalid` on every erased record — the Signatures tab
   would light up as if the shop's evidence had been tampered with. As the code stood, "strip
   medical" and "preserve verifiable signed evidence" were mutually exclusive.

There is no prior ADR anywhere in this repo on retention periods, subject erasure, or GDPR/CCPA.
This record establishes the mechanism only; **when** a shop may point it at a real diver is
blocked on HD-10/HD-11 (counsel's view on erasure versus signed evidence).

## Decision

Add a second, distinct removal operation: **anonymize and keep** (`anonymizeDiver`,
`src/features/records/anonymize.ts`). It destroys identity and medical content across the shop's tables and
preserves the *evidence skeleton* of every signed release — timestamps, template snapshot, trip
linkage, signature method, attesting staff member, and a seal.

### Resolving the HMAC conflict: integrity version 2

`waiver_records.integrity_version` was already on the schema and always `1`; it now means
something. A record is verified against **the version it declares**, never against a guess:

- **Version 1** — a signed release as captured, including `signed_name` and `medical_answers`.
  Unchanged; every existing record keeps its seal and its meaning.
- **Version 2** — the erasure-survivor field set: id, shop, booking, person, template
  id/title/version/body, status, signature method, `recorded_by_person_id`, `consented_at`,
  `signed_at`, `medical_review_required`, `completed_at`, `created_at`, plus `anonymized_at` and
  `anonymized_by_person_id`. Computed at erasure time and written in the same transaction as the
  strip.

The v2 metadata carries an explicit `version: 2` key. That is domain separation, not decoration: an
imported record can legitimately have no signed name and no medical answers, which is exactly the
case where a v1 digest could otherwise collide with a v2 one over the same row. A version this
build does not recognize reads as `invalid`, never as valid — a seal that cannot be checked must
not present itself as checked.

`medical_review_required` deliberately **survives**. It is a medical assertion, but `status`
(which must survive) already encodes it, so stripping it would erase nothing `status` does not
reveal while leaving a `medical_review` row that contradicts itself.

The erasure stamp is *inside* the seal rather than an annotation beside it, so back-dating who
erased a record, or by whom, is itself detectable as tampering.

**Be clear about the cost.** Anonymization is one-way and evidence-reducing. After it runs, nobody
— not the shop, not the diver, not a court — can verify the pre-erasure content of that release.
The v2 seal proves only that the surviving skeleton has not drifted since erasure; it says nothing
about what the signer's name or medical answers were. That is inherent to erasure, not an artefact
of this design, and it is precisely why the action is owner-gated, confirmation-gated, and
irreversible by construction.

### One way, structurally

`people.anonymized_at` is a separate column from `deleted_at`, and a check constraint
(`people_anonymized_stays_removed`) requires that an erased row stay removed. `restoreDiver` — a
live product feature with an undo affordance on the roster — refuses an erased record explicitly,
and the database refuses it again if a future caller forgets. An erased diver can never re-enter
the active roster half-blank.

### Authorization

Stricter than `can(…, "deleteDiver")` (owner **or** manager): erasure is **owner only**
(`can(…, "erasePersonalData")` / `canPerson(…, "erasePersonalData")`), re-read live from the database by
`anonymizeDiver` itself rather than trusted from its caller, and the staff surface additionally
requires the staffer to type the diver's name, verified server-side against the stored record.
Removal is a roster-hygiene chore a manager should own; erasure is a decision about the business's
own legal position. Two records are refused outright: **the actor's own** (`self`) and **anyone
holding a staff role** (`staff_member`) — a staff member's name on an activity event, roll call,
order, or attested waiver is the shop's accountability trail, not the diver's data, and staff
offboarding is a different problem.

A third refusal (issue #3805, Aaron's option A): **anyone an incident report under legal hold
links** (`incident_hold`) — a booking on the held report's departure at any status, a row in its
people (by person, by seat, or an outsider name the erasure's own name sweep would redact), a
place on its crew (trip assignment or a crew roll-call mark), or the report's own staff columns
(who started or filed it, raised, was reached by or found in the missing-diver alarm, sent the all
clear, or wrote an addendum). Erasing them would clear that departure's evidence while a claim is
open. The owner sees why and releases the hold first; nothing changes until then. Every report
that links the person is locked `FOR SHARE` before its hold is read, so a hold placed while an
erasure runs waits for it, and the outsider sweep skips held reports on its own as well. A held
draft cannot lose a person from its people list while the hold stands.

### Amendment, 2026-08-21 — erasure runs on a deleted record only

The control shipped at the foot of **every** diver's record, which is also the record a staffer
opens to take a payment, verify a card, or read a note. A one-way write does not belong on a page
somebody arrives at for six other reasons: the diver must be **deleted** (`people.deleted_at` set)
before the erase is offered or accepted.

This costs nothing and buys the step that was missing. Deletion is reversible (ADR
20260820-every-delete-is-soft), it is the state an erasure request describes anyway, and doing it
first puts the record's own "This diver is deleted" card on screen above the control — so the
staffer reaches the typed-name confirmation having already decided about this person once.

`erasePersonAction` enforces it, not only the page: a tab left open on a record that was deleted
and then restored would otherwise post an erase at a diver who is back on the roster. The refusal
(`?notice=erase-requires-delete`) carries no `?form=`, because on a live record the erase section
is not rendered — it reads in the page banner instead, directly above the Delete control it is
asking for. `divers.erase.noUndoNote` lost its second sentence in the same change: "Deleting them
instead is the reversible option" pointed at a step the reader has already taken.

### What is destroyed, per table

The rule: **rows that are only about the person and are not evidence of a past safety event are
deleted; rows that are evidence are kept and their personal fields scrubbed.**

| Table | Treatment |
| --- | --- |
| `people` | `full_name` → `[anonymized]` sentinel (NOT NULL); `email`, `phone`, `emergency_contact_*`, `date_of_birth`, `dive_insurance`, `locale`, `courtesy_email_opt_out_at`, `no_certification_declared_at` → null; `deleted_at` set; `anonymized_at`/`anonymized_by_person_id` stamped. Email must go to **null**, never a sentinel — `people_shop_email_unique` is a partial unique index on `lower(email)`, and a shared sentinel address is both a collision hazard and not an erasure. |
| `person_roles` | rows deleted — nothing downstream may treat an erased record as an active diver |
| `waiver_records` | `signed_name`, `medical_answers`, `shop_answers` (the shop's own questions as answered; outside the v2 seal, and a v2 record that carries either answer column again verifies `invalid`), `medical_alert` (the diver's medical alert for the crew; outside the v2 seal on the same terms), `imported_from_label`, both `import_source_*_url`, `started_at` → null; `token_hash` rotated to an unissued value and `expires_at` pulled to now (the URL *is* the capability); a still-pending record marked superseded; re-sealed under v2. Every door's draft of these releases (`waiver_drafts`, one row per counter code, release link or thread, issue #4130) is deleted by `clearWaiverDrafts` (`src/db/waivers/waiver-drafts.ts`), which erasure and both identity repoints call, so a pending link moved to another diver keeps no draft its typist's erasure could not reach. Only an already-sealed record is re-sealed — erasure must not mint assurance a signing never had. |
| `certifications`, `specialty_certifications`, `nitrox_certifications` | `identifier` → a unique redacted value (NOT NULL, inside a partial unique index); `card_image_url` → null + blob queued; `review_note`, `imported_from_label` → null; `deleted_at` set. The *sighting* survives: agency, level/specialty, status, `reviewed_at`. |
| `rental_fit_profiles` | row deleted (body measurement) |
| `trip_waitlist_entries`, `last_minute_list_entries` (+ its unsubscribe tokens), the person's `capabilities` (courtesy-email unsubscribe; issue #2710) | rows deleted |
| `internal_notes` | rows deleted — `body` is NOT NULL with a non-blank check, so there is nothing to redact it *to*, and staff prose about a person is personal data end to end |
| `activity_events` | the row is rewritten to `ACTIVITY_REDACTED` — `code` → `redacted`, `params` → `{}` — so the line reads `[redacted]` in the reader's own language; the row, its actor, and its timestamp stay. (Until 20260910-the-trail-is-a-code-and-names this was a free-text `message` column replaced with the literal `[redacted]`; the outcome is unchanged, and redacting the payload alone would have left the verb standing.) Swept four ways — by booking, by actor, by `subject_person_id` (the person a line is *about* where no seat carries it: a note written on the diver's record), and by **matching the stored name on word boundaries** (`~*` with `\y`, case-insensitive, over `params` as text) as a backstop for a row that names the diver while hanging off someone else's seat or none at all. The name match used to be the *only* handle on a record-scoped note, whose subject lived solely inside the message text; `subject_person_id` carries it outright as of #615. The first three are exactly the predicate `pagedDiverActivity` reads under (`src/db/platform/operations.ts`) — they move together or not at all, so what a shop can read about a person and what an erasure destroys stay one set by construction. See "Bounding the name match" below: the match is anchored and has a minimum length, and its match count is logged. One line is field-level instead (issue #2315, product owner 2026-10-13): an `order_refunded` line about the erased customer, written by someone else, keeps its row, code and actor; `subject_person_id` → null and `params` → the actor's name alone, so the shop still knows who refunded. That treatment is limited to `order_refunded` on purpose: every other money line (`seat_refunded`, `payment_marked_refunded`, `payment_waived`, `payment_balance_written_off`, `party_marked_paid`, `dashboard_refund_matched`) hangs off a seat, and a seat's line goes whole with the seat, so after an erasure the log no longer says which staffer acted on that seat's money. The payment trail (`booking_payment_events`) keeps the amounts and operations, and has no actor column. A known limit, accepted on review 2026-10-16. |
| `trips`, `trip_series` | untouched. A title that mentions the diver is the shop's own word (amendment 2026-11-01; formerly issue #2315). Past `departure_retitled_by_erasure` activity lines stay, as a real past act. |
| `trip_change_events` | untouched. Values are staff-typed plan text; a mention of the diver is not redacted (amendment 2026-11-01). Kept for ever (`src/db/schema/facts/`). |
| `review_moderation_events` | `reason_note` → `[redacted]` on the diver's own reviews; the action, reason code and moderator stay. A note on someone else's review that names them stays (amendment 2026-11-01). |
| `roll_call_events` | `note` → null; the boarding fact stays. Offline notes on a retained booking are accepted when their shop/trip/snapshot-bound signature matches the current erasure epoch. Text from an older epoch is omitted only when the seat's diver is the one erased; a stale note about anybody else stays (issue #3569). Unverifiable text is always omitted. Status and tap time stay either way. |
| `staff_credentials`, `staff_credential_history`, `roll_call_crew_events` | For the directly erased person, credential fields (`name`, `issuing_body`, `identifier`, issue/renewal dates and review note) are cleared and credential history rows are deleted; their own crew roll-call fact stays while the private note, credential snapshot and capture timestamps are cleared. A note on another crew member's row that mentions the diver is staff prose and stays (amendment 2026-11-01). Roll-call and checklist note writes share the shop erasure fence. The fence orders the diver's own note against the sweep. Each successful erasure advances a shop-wide epoch in that same transaction. Offline snapshot issuance signs the epoch and a monotone per-trip snapshot revision with a server-issued snapshot id while reading the roster under the shared fence. A late older same-epoch response cannot replace a newer device copy. Diver and crew writers compare that epoch under the shared fence: an old queued event about the erased person (their seat, or their own crew row) still writes its roll-call mark and tap time but omits its free-text note and reports the disposition; one about anybody else keeps its note (issue #3569). The device clears that note only after acknowledging the result. Both live and offline notices identify affected records by short non-name references and checkpoint or checklist location; stale snapshot names are never used. Device clocks and editable event timestamps do not establish the cutoff. Merge pointers and audit stamps stay on the shells. |
| `pre_departure_check_events` | Checklist status, tap time and notes remain; a note that mentions the erased diver is staff prose and stays (amendment 2026-11-01). Live and offline note writes share the erasure fence. A checklist note is nobody's own data, so an offline note from an older snapshot is kept (issue #3569). One from an unverifiable snapshot is omitted while its `checked`/`cleared` result and tap time are retained; the device clears that note only after acknowledging the disposition. |
| `bookings` | `group_preference` → null; the seat stays |
| `booking_payments` | `note` → null |
| `booking_capabilities` | revoked and expired |
| `calendar_feeds` | revoked (a live feed URL is a standing read credential) |
| `user_accounts` (if any) | `email` → a unique unusable address (NOT NULL + globally unique), `hashed_password` → a value nothing verifies against, `email_verified` → false, `email_verified_at` → null, `status` → disabled; `account_tokens`, `account_security`, `account_sessions` and `auth_provider_accounts` deleted. The last of those is better-auth's `account` model — nothing writes it while no provider is configured, and the delete is there ahead of the row so that enabling a provider does not quietly make an erasure incomplete (issue #1594). `account_step_ups` needs no delete of its own: it cascades from the sessions above it. Better-auth's `auth_verifications` goes too, swept by `identifier` (the account id or the address) because it carries no foreign key to find it by — a pending row holds the address in clear and a live bearer token in `value`. |
| `prior_visits` | `title`, `status_label`, `amount_label`, `source_label`, `source_reference` → null; `dedupe_key` → a unique redacted value; `visited_on` stays (the shop's own history) |
| `imported_payment_history` | `title`, `status_label`, `amount_label`, `payment_reference`, `receipt_reference`, `source_label`, `source_reference`, `stripe_reference`, `receipt_document_url` → null (+ the receipt blob queued under the new `payment_receipt` kind); `dedupe_key` → a unique redacted value. `amount_cents` and `currency` **stay**: they are the only two columns a shop reads as its own money rather than as a sentence about a person, and the unverified-import slice of the financial aggregates is built from them. The table is in both export bundles, so an unerased row left the building with the next export (issue #1607). |
| `prior_gear_assignments` | `status_label`, `source_reference`, `note` → null; `dedupe_key` → a unique redacted value. The window and the unit stay — which unit was out and when is the register's own record. |
| `gear_reservations` | `return_note` → null, on both holder shapes (a bookingless counter rental carries `person_id`, a rental against a seat carries `booking_id`). Staff prose about how a unit came home; the reservation, its window and its outcome stay. |
| `booking_payment_events` | `note` → null. `setBookingPayment` copies the note onto every transition it appends, so scrubbing `booking_payments` and leaving the trail left the same sentence legible in full history. |
| `trip_last_minute_promo_recipients` | `email` → a unique redacted value, swept **twice** — by `person_id`, and by the address itself, because an unmerged duplicate person keeps this diver's address on its own recipient rows where the key cannot reach it (issue #1622). The row stays. That a deal reached N people on a departure is the shop's own record, and with the address gone it is not a fact about a person. `person_id` stays for the reason `course_inquiries`' does. |
| `waiver_deliveries` | `detail` → null, and `waiver_records.delivery_error` beside it. Both hold the provider's own words for a bounce, which quote the address they failed to reach — the same reason `notification_deliveries.provider_detail` is cleared. |
| `orders.description`, `order_line_items.description` | → null / `[redacted]` (the second is NOT NULL). Staff-typed free text on the invoice form, which `src/db/export/index.ts` already excludes from **both** bundles as third-party-naming — `diver-export.test.ts` pins that header with a seeded "Split with ⟨name⟩'s buddy this trip". Excluded from an export and left on the row after an erasure was not a consistent answer. |
| `tips.checkout_url`, `booking_checkouts.checkout_url` | → null. Stripe's hosted Checkout page, minted with `customer_email` taken straight off `people.email`, so it renders the address the diver was erased for — the same argument that already nulls `orders.hosted_invoice_url`. Bounded by session expiry; the column is not. |
| `gear_reservations.return_note` (amended) | → `[redacted]` where `return_outcome` is `service_concern`, → null otherwise. A blanket null left a unit flagged for service with a silently empty note, which reads as "nobody said" — the reading the column's own docblock warns against. |
| `trip_reviews` | `comment` → null, **unpublished** (`published_at` null) |
| `orders` | `hosted_invoice_url`, `invoice_pdf_url` → null — publicly reachable Stripe pages rendering the customer's name and email |
| `recap_photos` | rows deleted + blob queued (photographs of the diver) |
| `notification_deliveries` | `provider_detail`, `send_error` → null (bounce text quotes the address) |
| `notification_delivery_attempts` | `send_error` → null. The append-only twin of the row above, written from the same `delivery.detail` in the same call, so it quotes the same address; scrubbing only the denormalized latest state would leave the address in the history behind it. `send_error_code` is a provider code, not prose, and stays. |
| `booking_checkouts` | `customer_email`, `checkout_url` → null. Two asymmetric sweeps — see "The checkout's copy of the address" below. |
| `trip_last_minute_promo_recipients` | `email` → a unique unusable address. The row stays and, with the address gone, holds nothing but a `person_id` pointing at a row that has itself been erased. `person_id` stays for the reason `course_inquiries`' does — it points at a row that has itself been erased, and keeping it is what makes a replayed erasure reach the same rows. Found by the person-reachable sweep issue #1607 asks for; the table is in the portable export bundle, so the address was leaving the shop with every deal the diver had ever been offered. |
| `notification_send_queue` | rows deleted, matched case-insensitively on `recipient_email` or `subject_email` against the diver's address, and on `booking_id`; this shop's rows only. A guardian's address is not swept here by address: queued mail tied to the diver's bookings goes by booking, and a sibling's mail to the same parent stays (issue #2949). A guardian address only this diver's releases held (read before the waiver scrub nulls it) takes its `email_bounces` rows and its quotes in `notification_deliveries` / `notification_delivery_attempts` free text with it; one still on another diver's release or a live person's record here stays. Another shop's rows are never touched. The one un-normalized PII blob; a work queue, not evidence. |
| `form_drafts` | rows **deleted**, matched on the erased address appearing as any value in the `fields` blob (issue #1620). `person_id` is the *author*, so no person-scoped sweep reaches the subject — a `new_diver` draft holds a third party's name, address, phone and emergency contact under a staffer's id. The bound the table was trusted for is weaker than it reads: `NEVER_DRAFTED` excludes card, medical and token fields but not those four, and the retention prune runs **weekly** against its one-day cutoff, so a draft could outlive an erasure by five more days. Deleted rather than redacted for the send queue's reason — a work queue is not evidence, and a half-typed form with the identity removed helps nobody. Matched on the address only: a name would reach a namesake's draft and a phone is shared across a household. |
| `course_inquiries` | `name`, `email`, `phone`, `timing`, `message` → null, matched on `person_id` (snapshotted at capture) first, then on the diver's email or phone — see residuals. `person_id` is left in place: it points at an already-erased row, and keeping it is what makes a replayed erasure reach the same leads. |
| `processor_erasure_obligations` | *written, not scrubbed* — one row per `orders.stripe_customer_id` (deleted at Stripe after this transaction commits) and one per `orders.stripe_invoice_id` (no API reaches it; the shop files a Stripe data-deletion request) ([20260803-processor-erasure-obligations](20260803-processor-erasure-obligations.md)) |

### The checkout's copy of the address

`booking_checkouts.customer_email` is the same class of un-normalized PII as the send queue — a
durable address with no `person_id` — and it is more than a stale column. Erasure cancels no booking
and settles no payment, so an erased diver with an open, unexpired checkout on a **future** trip
remains a live candidate for `sendDueCheckoutRecoveries`: none of its disqualifiers (cancelled trip,
cancelled booking, settled payment, departed trip) fires, and the next daily cron tick would email
the address the shop has just told the diver it destroyed.

The column holds the **submitter's** address, and `booking_checkout_bookings` carries no lead marker,
so the purchaser cannot be re-derived from the join. The party case therefore cuts both ways and the
two sweeps are deliberately asymmetric:

1. **By address** (`lower(customer_email) = ` the diver's, shop-scoped). Both callers of
   `startBookingCheckout` pass a `people.email`, so a stored address equal to this diver's is theirs
   whoever the checkout covers — including a party they paid for but hold no seat on, which the
   booking join cannot see at all. Address **and** hosted page nulled unconditionally: the page is
   the same Stripe object rendering the same customer, on the argument that already nulls
   `orders.hosted_invoice_url`, and `startBookingCheckout` hands an unexpired `pending` row's
   `checkout_url` to whoever starts checkout on those same bookings next, so nulling only the
   address left the party checkout — the one row the join cannot reach — as a live pointer at the
   erased address (issue #1722). Co-travellers on that party lose the hosted link and the recovery
   nudge; the reuse branch reads a null URL, falls through and mints them a fresh session, and staff
   can quote one too. That is a cost of erasure, not a reason to leave the address standing.
2. **By booking, only where the checkout covers nothing but this diver's own seats.** This reaches an
   address that is theirs but no longer on their person row — changed after checking out — for which
   the join is the only handle. It deliberately stops at a mixed party: an address that survived
   sweep 1 on a checkout covering other divers is, as far as the row can tell, a live third party's,
   and blanking it would destroy a bystander's contact detail and take the rest of the party's
   payment link with it, to erase an address that is probably not the erased diver's.

The checkouts are **blanked, not expired.** Marking a row locally `expired` while Stripe's hosted
session is still open would make `markCheckoutPaidBySessionId` refuse a completion that genuinely
captured money (its `paid_disqualified` branch), which is a worse failure than an unpaid row that
lingers. With no address the recovery scan cannot send, and the row leaves the candidate pool on its
own once the session expires or the trip departs.

### Bounding the name match

The `activity_events` name sweep matches the stored name against **every row in the shop**, so
its bound is load-bearing. `personSchema.fullName` requires only two characters, and the sweep was
originally a substring (`ILIKE '%name%'`) match: erasing a diver named `Al`, `An` or `Ed` would have
run `%an%` across the shop's whole operational history and irreversibly replaced most of it with
`[redacted]`, inside the erasure transaction. The blast radius of that over-reach was not "a line of
history" — it was the log.

Two bounds, both in `src/features/records/anonymize.ts`:

- **Word-boundary match.** `~*` with a `\y`-anchored, regex-escaped pattern, so `An` matches the word
  `An` and nothing inside `Dana`, `manifest` or `changed`. The anchors are applied only where the
  name's own first/last character is a word character — `\y` between two non-word characters is
  never a boundary.
- **A minimum of three word characters** (`MIN_NAME_MATCH_CHARS`). Below it the name sweep is skipped
  entirely: at two characters the name is simultaneously the weakest identifier on the record and the
  most indiscriminate matcher available, and a one-character name would match the bare `x` in
  "3 x tanks". The booking-scoped and actor-scoped sweeps still run.

What survives is the intended over-reach and only that: an event naming a *different person with the
same name* loses its wording. That trade is still the right way round — a line of history against a
name someone asked to have forgotten — but it is a line, not the log.

### Fuzzy predicates are logged

Several sweeps match on something other than a foreign key and can therefore reach a third party's row
in the same shop. None is cross-tenant and all are owner-gated, so this is a visibility problem, not
a containment one: each logs `anonymize.fuzzy_match` with its predicate name and the number of rows
it reached (ids and counts only — never the matched name, address or number), and each runs *after*
the exact sweep it sits beside so the count is the over-reach in isolation.

| Predicate | What it can reach that isn't the diver's |
| --- | --- |
| `activity_event_name` | an event about a different person with the same name |
| `date_interest_phone` | a partner's or child's interest on a shared household number |
| `send_queue_recipient` | a live person's queued mail, when a soft-deleted duplicate shares their address — `people_shop_email_unique` is partial on *live* rows, so the duplicate is legitimate |
| `booking_checkout_sole_occupant` | the address of someone who booked a seat purely on the erased diver's behalf |
| `form_draft_address` | a staff member's unfinished form about a *different* person who shares the address — the same soft-deleted-duplicate case as the send queue, and the draft is lost rather than redacted |
| `form_draft_phone` | the same, on a household number — the over-reach `date_interest_phone` already accepts. Reached for because `people.email` is nullable and a phone-only walk-in's draft would otherwise survive |
| `form_draft_name` | the same, on a namesake. Anchored on word boundaries and refused below three word characters, like every other name match here. It is what makes the draft sweep unconditional, since `people.full_name` is NOT NULL |
| `last_minute_recipient_address` | an unmerged duplicate person's record of a deal sent to the shared address; the row survives, only the address is replaced |

`date_interest_phone` is deliberately **not** tightened to "…and the interest carries no email":
that would drop the real case it exists for, a diver who used a different address on the public interest
form than the one on their record.

Blob objects (card photographs, recap photos, imported waiver documents) are retired through the
existing `media_deletion_attempts` ledger
([20260723-media-validation-and-deletion](20260723-media-validation-and-deletion.md)) rather than a
new mechanism; two enum values, `certification_card` and `waiver_document`, are added. The queue
row commits with the scrub and the durable nightly retry performs the provider call, so no network
call sits inside the erasure transaction.

The whole scrub is one transaction. A half-erasure — identity gone from `people`, medical answers
still in `waiver_records` — is the worst outcome available.

### Amendment, 2026-09-10 — the table above is enforced, not merely written down

Six of the rows above were added on one day by running a sweep rather than by anyone reading the
code, and that is the point of this amendment. Until then the only thing checking this promise was
`src/features/records/anonymize.test.ts`: per-table cases somebody thought to write, so a new table holding a
diver's details was invisible until a person thought of that table. Two had already been found that
way and only by a `security-reviewer` pass on unrelated work (`auth_provider_accounts`, then
`auth_verifications`); a third, `trip_last_minute_promo_recipients`, was live rather than latent.
The asymmetry was the wrong way round: an incomplete demo reap strands a shop behind a foreign-key
violation, while an incomplete erasure reports success.

`src/db/records/erasure-coverage.test.ts` closes the class. Every table a foreign key connects to `people`,
run to a fixed point — 92 of the schema's 116 — must be **either** written by `anonymizeDiver`
**or** carry a written reason in its facts (`erasure`, `src/db/schema/facts/`). Adding a table without deciding fails, and
the failure names the table.

Three limits it states rather than papers over, because each is a way a diver's details could still
survive a green run:

1. **It proves a table was *considered*, not that the statement is right.** The write set is read
   from the source of `anonymize.ts`, deliberately reversing the delete-path guard's instrument:
   running the real path through a recording Proxy sees only about 30 of the tables it writes,
   because the erasure's conditional branches never all fire for one fixture, and every table a
   fixture cannot reach would have to be keep-listed — which is exactly where a deleted statement
   hides. A last test runs a real erasure through a recorder and fails on any table the static read
   cannot see, which is the other half.
2. **"Written" is table-level.** A table the sweep counts as handled may still have a column nobody
   scrubbed. That is what the per-table cases in `anonymize.test.ts` are for; the sweep guarantees
   only that no table was *forgotten*.
3. **It cannot *find* a table reached by text — so it asks about all of them.** The closure follows
   declared foreign keys, so a table naming its person as an address or a polymorphic subject id is
   outside it, which is how `auth_verifications` hid. No pattern over column names fixes that: the
   first draft of this guard tried one and missed both a bare `person_id` with no foreign key and
   anything holding a person under a column named something else. The complement is therefore the
   **whole** outside: all 24 tables the closure does not reach carry a written reason too, so a new
   table lands in one list or the other on the day it is added. What remains outside is judgement
   rather than coverage — the guard makes someone answer for every table, and a `security-reviewer`
   pass is what checks the answer.

### Residuals — what this cannot erase

- **`orders.stripe_customer_id` and `stripe_invoice_id`** are `NOT NULL` pointers into the shop's own
  Stripe account, and the local scrub cannot rewrite either. Both are now handled by
  [20260803-processor-erasure-obligations](20260803-processor-erasure-obligations.md), and they are
  handled differently: the **customer object is deleted** through `DELETE /v1/customers` after this
  transaction commits (it holds no charge, invoice or dispute, so the shop's tax and chargeback trail
  survives it — the "keep it for the financial record" objection was checked and is wrong), while the
  **name and email Stripe snapshots onto each finalized invoice** has no API behind it and is
  recorded as an obligation the shop clears with a data-deletion request to Stripe. The Stripe call
  can never fail the erasure: a failure leaves a visible, retryable `owed` row instead. **An erasure
  with an undischarged obligation is genuinely incomplete**, and any commitment made to a diver must
  say so.
- **`course_inquiries` carries a `person_id` only when capture could know one.** A lead is written
  from a public page before any person need exist, so the column is nullable and the sweep still
  leans on the email or phone the diver supplied. What `person_id` adds is the one case those two
  cannot cover: `recordCourseInquiry` snapshots the link when the supplied address exactly matches a
  live diver of this shop (`people_shop_email_unique` makes that at most one row), so a diver who
  later changes their address does not thereby take their own lead out of reach. Never resolved from
  a phone number — a household number is shared — and never back-filled by a matching job, because a
  link inferred after the fact would erase a bystander's lead. **An inquiry written with no email, or
  with an address no diver of this shop held at the time, and carrying neither a matching email nor
  a matching phone at erasure, is still not reached.** That residue is narrower than it was, not
  closed; closing it needs a human saying "this lead is that diver", not fuzzier matching.
- **A checkout address that is the diver's but no longer on their person row, on a party that also
  covers other divers, is not reached.** Sweep 1 misses it (the addresses differ), and sweep 2 stops
  at a mixed party on purpose (see above). Reaching it would mean blanking whatever address a
  mixed-party checkout carries, which destroys a bystander's contact detail in every case where the
  submitter was in fact someone else. Narrow today: both callers write the column straight from a
  `people.email`, so this needs the diver to have changed their address between checking out and
  being erased.
- **A diver whose full name has fewer than three word characters keeps the wording of a
  diver-scoped activity event.** The name sweep is skipped below that length (see "Bounding the name
  match"); the booking- and actor-scoped sweeps still run, so only an event with a null `booking_id`
  written about them by someone else — a private note — retains a one- or two-character name. That
  is a far smaller leak than what the unbounded match cost.
- **A diver whose only Stripe footprint is a tip gets no obligation row.** The processor ledger
  reads `orders`, and a tip mints its own Checkout session and Customer without one. Nothing local
  leaks — the hosted URL is nulled above — but the promise that an unfinished processor erasure
  *says so out loud* is not kept for that diver. Tracked as
  [#1621](https://github.com/AaronBuxbaum/diveday/issues/1621).
- **A crew photograph of the day can show an erased diver, and no code can know it does.**
  `trip_recap_photos` is keyed to the departure and to the staff member who uploaded it, and is
  shared with everyone on that trip's recap. The erasure deletes `recap_photos` — the ones attached
  to a *diver* — and cannot reason about what is inside an image attached to a trip. This is a keep
  with a residual, not a table holding nothing about a diver.
- **Re-importing the same file after an erasure resurrects the labels it destroyed.** The scrub
  rotates `dedupe_key` on `prior_visits`, `imported_payment_history` and `prior_gear_assignments` to
  a unique redacted value, which is what keeps those NOT NULL columns inside their unique indexes.
  A second run of the same export therefore no longer dedupes, and since `people.email` is now null
  the importer creates a fresh person and re-inserts every label. Inherent to holding an import at
  all — the source system still has the data — but it is a way an erasure can be undone by accident
  and the owner running the import should be the one who knows it.
- **What survives on `imported_payment_history` is pseudonymised, not anonymous.** `amount_cents`,
  `currency`, `occurred_on` and `person_id` stay, so the row is still a per-person spending timeline
  hanging off an erased record. That is the same call every other "the shop's own record of its own
  business" row here makes, and it is worth naming rather than leaving as an implication of the
  redaction list.
- **Backups and log aggregation** are outside the database and outside this ADR
  ([20260802-backup-and-restore-posture](20260802-backup-and-restore-posture.md) owns retention
  there). A restore from a pre-erasure backup reinstates the erased data.
- **Offline manifests** already cached on a crew device (`src/features/boarding/offline/`) are
  encrypted client-side copies with their own lifetime; erasure does not remotely purge them.
  A pending roll-call note about the erased person tied to an older signed epoch is discarded at
  sync while its mark and tap time are retained, and the local note is cleared after that
  acknowledgment. A refreshed snapshot with a newer epoch clears on the device only the erased
  person's own notes (a seat or crew row the fresh copy shows under the erased name, or an
  already-synced note whose subject the fresh copy no longer carries); every other queued
  roll-call and checklist note stays for the server to judge (issue #3569). The saved notice
  identifies each event by short record reference and checkpoint or checklist item, without
  showing discarded text or names from a possibly stale payload. A device that never syncs may
  retain the encrypted copy until the existing local expiry/cleanup rules remove it.

## Relationship to the archive and retention ADRs

- **[20260719-crud-archive-semantics](20260719-crud-archive-semantics.md)** says removal is soft and
  explicitly rejects hard-delete. This record **supersedes its diver bullet in part**: removal
  remains soft and reversible and stays the default, and every other entity's archive semantics are
  untouched. What changes is that soft removal is no longer the *only* thing a shop can do to a
  person record. The archive ADR's reasoning — that hard-delete "breaks historical context and can
  cascade through bookings, manifests, and assignments" — is honoured rather than overruled:
  erasure never deletes a booking, manifest entry, roll call, or waiver row. It blanks fields
  inside them.
- **[20260718-waiver-signature-retention](20260718-waiver-signature-retention.md)** and
  **[20260721-waiver-sign-once](20260721-waiver-sign-once.md)** require the retention model not be
  weakened. Erasure is the one operation that reaches into a completed record, so the guarantees
  are restated precisely: the template snapshot, version, and the fact and timing of signature are
  still immutable and still sealed; what is destroyed is the *signer's identity and medical
  content*, only ever by a deliberate owner action, only ever recorded inside the new seal. The
  retention ADR's own closing sentence already anticipated this — "retention duration, deletion
  requests, and jurisdiction-specific language remain shop-policy work before production
  deployment."

## Alternatives considered

- **Hard-delete the person and cascade** — destroys bookings, manifests, roll call, and signed
  releases; exactly what the archive ADR rejected, and it would leave the shop unable to show a
  release was ever signed.
- **Keep the medical answers, erase everything else** — not erasure. The medical questionnaire is
  the most sensitive thing on the record.
- **Drop `signedName`/`medicalAnswers` from the v1 HMAC field set instead of adding v2** — silently
  weakens every existing seal, including records nobody asked to erase, and makes a substituted
  signer name undetectable forever.
- **Leave erased records reading `invalid`** — trains staff to ignore the one indicator that
  distinguishes tampering from routine erasure, which is worse than no indicator.
- **Encrypt personal fields and throw away the key ("crypto-shredding")** — a real option, and
  strictly better for backups, but it needs a key-management story, a migration of every existing
  row, and reader changes across the whole app. Revisit if the backup residual above becomes the
  binding constraint.
- **Owner-or-manager gate, matching `can(…, "deleteDiver")`** — rejected; see Authorization.

## Consequences

Makes easy: honouring a diver's deletion request without destroying the shop's legal position; a
Signatures tab that distinguishes *erased* from *tampered*; blob cleanup that reuses the existing
durable ledger; an export bundle that carries `anonymized_at` so a destination system can tell an
erased record from an incomplete one.

Makes hard: nothing about the erased diver can be recovered or re-verified, including by the diver.
A shop's public review average moves when an erased diver's review is unpublished. Any future
column holding personal data must be added to `scrub()` **and** its per-table assertion in
`src/features/people/divers/store.test.ts`; a new column that is missed is a silent leak, which is why the test asserts
table by table rather than through a read helper that might filter it out of view.

Commits us to: `waiver_records.integrity_version` as a real, dispatched-on version number, and to
adding a version 3 (rather than editing v1 or v2) if the sealed field set ever changes again.

**Escape hatch.** If counsel (HD-10/HD-11) concludes a signed release may not be altered at all,
the mechanism is disabled by removing the owner-only gate's UI and refusing in `anonymizeDiver` —
the schema columns and integrity v2 stay harmlessly unused, and no already-erased record is
affected. If counsel instead requires erasure to reach backups, the crypto-shredding alternative
above becomes the migration, costing a re-encrypt of every personal column and reader changes
across the app.


## Amendment 2026-11-01 — erasure removes the person's own data only

Owner decision (issue #3437): erasure removes data **about the erased person, reached by a key to
them** (their record, seats, address, phone, reviews, merged shells) and the copies of their own
name kept as the only handle on a record of them (activity `diver` params, buddy-team member
names, an incident outsider row typed for them, a form draft). It does **not** search words other
people wrote for a mention. No longer swept: trip and series titles, `trip_change_events` values,
moderation notes on other people's reviews, other crew members' roll-call notes, checklist notes,
internal notes filed under another diver, and incident narratives and addenda. This reverses the
2026-10-13 title call (#2315) and the mention sweeps added from security review. The "Bounding the
name match" rules above still govern the handles that remain.

**Accepted residual:** a phone number, address or health note a staffer typed next to the name in a kept sentence (another diver's internal note, a change value, a moderation note, an incident narrative) now stays with it, and the full-shop export carries it. Erasure does not search free text for the person's email or phone. Revisit if counsel asks. The stale-offline-note discard is narrowed the same way: only the erased person's own roll-call or crew note is dropped (issue #3569). A stale offline note about somebody else, written from a pre-erasure snapshot and synced after the erasure, may name the erased person in staff prose; that sentence stays, like any other staff prose that mentions them.

## Amendment 2026-11-02: one delivery table (issue #2728)

`notification_delivery_attempts` is dropped. `notification_deliveries` holds one row per send, so
the scrub of `provider_detail` and `send_error` by booking (and by a guardian's quoted address)
reaches every send, not only the latest; the rows naming the attempts table above no longer apply.
