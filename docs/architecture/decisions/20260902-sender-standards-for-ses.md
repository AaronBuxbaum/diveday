# 20260902-sender-standards-for-ses — Every email meets the standards SES's production review reads for

- **Status:** Accepted
- **Date:** 2026-09-02

## Context

AWS refused DiveDay's first SES production-access request with its standard no-reason "final
decision" wording. The review is a human reading a use case against a fixed list — how addresses are
obtained, what happens on a bounce or a complaint, how a recipient opts out, whether the mail is
authenticated and monitored — and the app already did most of it (one-click unsubscribe, the
bounce/complaint webhook, account-level suppression, DKIM and a custom MAIL FROM,
[20260803-ses-sole-email-provider](20260803-ses-sole-email-provider.md)). Four things it did not do,
each of which a receiving mailbox or a regulator also expects of a legitimate sender:

- Every message left as `DiveDay <noreply@ses.dive.day>` with no `Reply-To`, while greeting as the
  shop. A diver who hit reply on a booking confirmation wrote to a dead letter box.
- The commercial kinds — the ones carrying an `unsubscribeUrl` — named no postal address, which
  CAN-SPAM (16 CFR 316.2) requires of the sender of a commercial message.
- A spam complaint reached SES's suppression list and the shop's dashboard, and nothing else: the
  person's record still offered them courtesy mail, and a later change of address on that record
  would have resumed it. The courtesy kinds also record no provider message id, so a complaint on
  one could not even be traced to a shop.
- Nobody was alarmed on the two numbers SES's enforcement actually reads, the account bounce and
  complaint rates, until AWS itself paused sending.

## Decision

- **A notification carries an optional `sender` profile** — `replyTo` and a one-line
  `postalAddress` — resolved from the shop row (`shops.contact_email`, `shops.address_*`) at the one
  place every shop-scoped send passes through (`src/db/messages/notifications/`), never by the twenty
  composers. The SES adapter sets `Reply-To` from it; `render.ts` closes every commercial message
  with the shop's name and address. A shop with neither on file sends exactly as before: nothing is
  guessed, and there is no blank line.
- **Every send is tagged** with its shop and kind (`diveday_shop`, `diveday_kind` — SES `EmailTags`),
  which SES echoes on every event. That is what lets a complaint be filed by *address within a shop*
  rather than by a message id the courtesy kinds never stored.
- **A complaint is an unsubscribe.** The webhook opts the complained-about address out of courtesy
  mail (`people.courtesyEmailOptOutAt`) and off every live last-minute-list entry in that shop.
  Transactional mail is untouched, the same line `courtesyEmailOptOutAt` has always drawn. A bounce
  opts nobody out — SES's suppression list already refuses the next send and the dashboard already
  shows the staffer the record to fix.
- **Two CloudWatch alarms on `AWS/SES` `Reputation.BounceRate` and `Reputation.ComplaintRate`**, at
  AWS's own review thresholds (5%, 0.1%), on the existing observability topic. Alarms only: AWS
  publishes the metric.
- The production-access request is re-made with a case text that names every one of these
  mechanisms by file and behaviour (`docs/engineering/ses-email-runbook.md`, "Production access:
  the request"), and the manual-action registry says so.

## Alternatives considered

- **Thread `replyTo`/`postalAddress` through every kind's schema and composer** — rejected: twenty
  call sites, and the one that forgot would ship a dead-letter sender silently. The send path is the
  choke point; the composer is not.
- **Send from the shop's own domain** — rejected for now: it needs per-shop DKIM verification and
  DNS a shop has to edit, and the review team's question is answered by `Reply-To` and alignment on
  `dive.day`. Worth revisiting when a shop asks for it.
- **Record a provider message id for the courtesy kinds so a complaint resolves by id** — rejected:
  a new tracking table per kind for a lookup the message tag already answers, and the tag also
  covers mail sent by a path that recorded nothing.
- **Opt a hard bounce out the same way as a complaint** — rejected: a bounce is a bad address, not a
  refusal, and the fix is a staffer correcting the record; suppressing courtesy mail on the record
  would hide the very thing they need to see.
- **Alarm earlier than AWS's review line** — deliberately not: on pilot volume one complaint in a
  thousand sends is already 0.1%, and a lower line would fire on noise nobody can act on.

## Consequences

`Reply-To` reaches the shop's front desk for every shop that filled in `contact_email`; the settings
form is the only place that address comes from. A commercial email grows one footer line for a shop
with an address on file. A complaint now writes to `people` and `last_minute_list_entries` from the
webhook, so `optOutAddressAfterComplaint` is scoped by the shop the tag names and blind to deleted
records. `observability.ts`'s cost arithmetic gains two alarms ($0.20/month). Supersedes nothing;
extends [20260814-checkout-recovery-is-commercial](20260814-checkout-recovery-is-commercial.md)'s
rule that a commercial send carries a way out with the rule that it also carries a sender.

## Amended 2026-09-02: a Reply-To address has to be proven, not typed

The security review of the first change rated it low but right: `Reply-To` was set from
`shops.contact_email`, a **format** check on whatever a manager typed, and nothing proved the shop
controlled that mailbox. A typo, or an address a manager does not control, would have routed every
diver's reply -- often carrying the medical or contact detail a waiver or readiness email asked for
-- to a stranger (issue #1288).

- `shops.contact_email_confirmed_at` is set only by opening a link sent to that address
  (`/confirm-contact/[token]`, a one-time bearer token minted per save that changes the address and
  per "resend", three-day expiry, hashed at rest, superseded by the next mint). The token vouches
  for one address: consuming it is a no-op if the shop has since typed a different one, and any
  change to the address clears the confirmation in the same write. Same lifecycle as the account
  tokens; the unsubscribe tokens' never-expire rule does not apply, since an unconfirmed address
  costs the shop nothing but `Reply-To`.
- `shopSenderOf` emits `replyTo` only from a confirmed address. An unconfirmed one is absent
  exactly as if none were on file; the postal footer is untouched, having no confirmation story.
- The settings row wears an "Awaiting confirmation" badge and a resend control until then, and
  nothing once confirmed -- confirmed is the quiet default.
- Not done, deliberately: matching the address's domain against the owner's account domain (front
  desks routinely live on another domain), and confirming `contact_phone` or the WhatsApp sender,
  each of which is its own question.

Two more sender standards landed with it: every send carries `Auto-Submitted: auto-generated`
(RFC 3834), so a diver's out-of-office never answers a booking confirmation; and the SES identity no
longer forwards bounce and complaint feedback as email to `noreply@ses.dive.day` -- the SNS event
destination is the one record -- while the configuration set publishes its own reputation metrics
beside the account-level ones the alarms read.

## Amended 2026-10-06: what makes a message commercial, and the staff trip invitation

This ADR described the commercial kinds as "the ones carrying an `unsubscribeUrl`", which is
circular: it names the field, not the test, and so a kind could be commercial and carry no field
without breaking anything written here. That is how the staff trip invitation went unnoticed until
every kind was rendered for the production-access case (issue #1953).

- **The test.** A message is commercial when the shop sends it to promote a seat, a deal or itself to
  someone who did not ask for that message (CAN-SPAM, 16 CFR 316.2). It is service mail when it
  confirms, protects or answers something the recipient did or asked for. A commercial kind carries
  a required `unsubscribeUrl`, and through it the postal footer; the field follows from the test.
- **The trip invitation splits by sender** (Aaron Buxbaum, 2026-10-06, H-20261006-staff-trip-invitation-service). A staffer answering a
  diver's own date request sends `trip_invitation`, service mail: no unsubscribe, and it reaches a
  diver who turned off courtesy email, because they asked. A staffer inviting a diver on the shop's
  records who asked for nothing sends `direct_trip_invitation`, commercial: the courtesy unsubscribe
  link, the postal footer, and no send at all to a person whose `people.courtesy_email_opt_out_at`
  is set (`deliverTripInvitation`, `src/db/trip-invitations.ts`). The staffer is told the invitation
  was recorded but not emailed.
- The courtesy unsubscribe line on every courtesy kind now reads "Stop optional emails from
  {shop}", since it already stopped more than wait-list and recap mail.

## Amended 2026-10-22: a seat the diver waited for is service mail

Every seat offer now comes from one table ([20261017-one-interest-with-a-scope](20261017-one-interest-with-a-scope.md)),
and its mail class is the 2026-10-06 test applied once (Aaron Buxbaum, H-20261005-one-interest-table-names D-2 option b,
2026-10-17; `offerMailClass`, `src/lib/bookings/interests.ts`). A seat on the departure the diver joined the
wait list for, and the reply to their own date request, are `seat_offer`, service mail, so they reach
a diver who turned off courtesy email. A cold invitation, a row carried or rolled to another
departure, anything from the last-minute list, and any offer carrying a deal are
`seat_offer_commercial`: the courtesy unsubscribe, the postal footer, the 24-hour cold-send window,
and no send to a person who opted out.
