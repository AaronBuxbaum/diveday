# `src/db/schema/payments.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## bookingPaymentEvents

A booking's money, as an append-only list of entries (DATA-M3, ADR
20260803-booking-payment-events). Each row is one **transition** of the
booking's payment state; the newest row by `seq` *is* that state, and the
`booking_payments` view below is nothing but that fold. There is no second
copy to drift from it: a refund appends a row, it never overwrites the
capture it reverses.

Shaped like the repo's other append-only trails (`roll_call_events`,
`activity_events`): nothing is ever updated or deleted in place (legal
erasure scrubbing `note` is the one exception), and a correction is a
further row rather than a rewrite. Written only by `setSeatSource` in
src/db/money/payments.ts, under the per-booking lock.

**Transitions, not writes.** A write that changes nothing material — a
replayed Stripe webhook re-running its self-healing cascade over an
already-settled booking — appends no row, so the list stays a readable
history instead of a delivery log.

**What each payment still holds.** `source_kind` with `checkout_id` or `order_id` names the payment an
entry is about, and `source_held_cents` is what that payment alone holds for the seat after it. The
newest entry of each payment written since the newest `decision` add up to the seat. `setSeatSource`
reads them to write the seat's total on every entry; no caller states a total. `provider` is who took
the newest receipt (`stripe`, `cash`, …), or null when only hand money paid. The `booking_payments`
view adds `hand_held_cents`, what the seat holds by hand, and `also_by_hand`, whether staff took or
settled money beside a receipt (ADR 20260803-booking-payment-events, amendments 2026-12-23 and
2026-12-25).

**Refusals are not here.** `setBookingPaymentIfNotFinal` swallowing a lesser
status over a refunded/waived row (or over a cancelled booking) appends
nothing; those refusals are reported as `payment.refused_*` log lines.

## stripeWebhookEvents

A ledger of every Stripe webhook event this app has ever accepted, keyed by
Stripe's own globally-unique event id. The row does **two separate jobs**,
and they are deliberately carried by two different columns:

 1. **The dedup claim** — `claimed_at`. `POST /api/webhooks/stripe` claims an
    event here before doing anything else, so a redelivered event is a no-op
    before it ever reaches a handler; belt-and-suspenders on top of each
    handler's own idempotent state machine (docs ADR
    20260719-stripe-connect-orders). A handler that throws *releases* the
    claim (`claimed_at` back to null) so Stripe's own retry genuinely
    re-reaches the handler (PAY-M1).
 2. **Chronological evidence** — `occurred_at`, Stripe's own event-creation
    time (not when we received it), which lets the `account.updated` handler
    — otherwise pure last-write-wins — refuse to apply an event that is
    chronologically older than one already delivered for the same connected
    account (`hasNewerAccountUpdate`).

The row is therefore **never deleted**: releasing a claim nulls `claimed_at`
and leaves the evidence standing. Deleting it instead would erase job 2 to
do job 1, and a *different*, older `account.updated` would then read as
fresh and regress `charges_enabled` — fail-open on the flag that gates order
and checkout creation.

## stripeCustomerId

The `cus_…` object Stripe created for this session, once Stripe says one
exists. Sessions are opened with `customer_creation: "if_required"`, so
Stripe mints a Customer only when it settles (or attempts to) and never
for an abandoned one: **null means no Customer object was created**, not
that a write was missed. Recorded so diver erasure can raise a real
obligation against it instead of guessing (ADR 20260803-processor-erasure-obligations) — the
same class of pointer
`orders.stripe_customer_id` already carries, and excluded from the shop
export for the same reason.

**For a row written before `20260911222255_checkout-stripe-customer`,
null also means the column did not exist yet**, and nothing on the row
tells that apart from the abandoned case. A `pending` row self-heals —
the webhook and `refreshCheckoutFromStripe` both record what Stripe
reports — but a `completed` one is never read from Stripe again, so its
null is permanent. There is no backfill because H-20260815-no-legacy says so: the rows
predating the column are seed and demo data. The promise that survives
either way is the manual half — `pushSessionTargets` raises
`stripe_checkout_session_snapshot` for every session row regardless of
this column, so an owner still files Stripe's data-deletion request and
erasure never reports that nothing is owed.

## appliedDiscountPercent

Percent off, as applied to *this* session at the moment it was created —
the one figure that makes the discount reconstructible later without
asking Stripe anything (PAY-M3). Both promotion flavors are percent-only
by house rule (`deals_discount_range`: 5..90 for a last-minute
deal, 1..100 for a shop-wide code) and neither restricts the
coupon to particular line items, so a single percent describes the whole
discount on the whole session, gear lines included.

Written only when a promotion code was genuinely handed to Stripe, never
merely because one was available, and never re-derived afterwards from
whatever promo happens to be live on the trip — that would discount
full-price divers on a promoted trip and under-refund people who owe
nothing.

Null means "no discount snapshot exists": an undiscounted checkout, or a
row written before this column existed. Those older rows keep the
conservative pre-column behaviour — a shop-wide code is still
reconstructible from its `deal_id`, and anything else falls back to the
asked total (`attributableTotalCents`, src/db/money/checkout-shares.ts). A completion
is never refused and never recorded as zero for want of this figure.
