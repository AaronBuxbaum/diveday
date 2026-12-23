# 20260721-deposit-cancellation-policy — Deposit at checkout and a declarative cancellation window

- **Status:** Accepted
- **Date:** 2026-07-21

## Context

[Checkout-at-booking](20260721-checkout-at-booking.md) shipped the mechanism for public payment but
with a deliberately provisional policy: full trip price per diver, no deposit tier, no cancellation
window. Those two gaps are the remaining half of **H-20260724-payment-deposit-cancellation-refund** and the last thing the
competitive analysis flags before
this checkout takes production money: every credible competitor offers a deposit-only option and a
stated cancellation policy.

H-20260724-payment-deposit-cancellation-refund's *policy* (what deposit, what window, whether the platform ever takes a fee) remains a
human-owned decision. This ADR ships the *mechanism* with conservative, opt-in defaults, the same
sequencing every prior payment slice used — the shop gets the knobs; nothing is on until a shop
sets it, and the specific dollar amounts and hours a shop chooses are theirs, not ours.

## Decision

- **Deposit is an optional per-diver amount on the trip.** `trips.deposit_cents` is nullable; null
  (the default) charges the full fare exactly as before. When it is a positive amount strictly below
  the per-diver price, checkout charges *that* now, labels the Stripe line "Deposit — {trip}", and a
  completed session settles the covered bookings to `deposit_paid` (which already clears the
  readiness board's payment gate, [20260718-payment-readiness](20260718-payment-readiness.md)) with
  the balance still owed. A deposit at or above the fare, or non-positive, is treated as no deposit
  and charges full — checkout is never a partial that leaves nothing due, and never a "deposit"
  equal to the whole trip. All of this lives in one framework-free helper, `checkoutCharge`
  (`src/lib/money/deposits.ts`), so the rule has a single definition and a single test surface.
- **The checkout row records what it charged.** `booking_checkouts.is_deposit` snapshots whether the
  session was a deposit, so completion settles to `deposit_paid` vs `paid` from Stripe's own
  evidence — not from re-deriving the trip's current deposit, which a shop may have edited since.
- **Cancellation policy is declarative, not automated.** `trips.cancellation_window_hours` is a
  nullable count of hours before departure during which a diver may cancel for a refund. It is
  *shown* — to divers at booking and on the confirmation, and to staff as a "refund-eligible until"
  cue on paid seats — and computed by `cancellationDeadline`/`withinCancellationWindow`. Refunds
  stay staff-initiated through the diver's payment context; this slice moves no money automatically.
- **The diver can pay the balance online** (amended 2026-12-22, decided on issue 5107). On by default
  wherever a deposit is taken: "Pay the rest now" on the diver's `/ready` page, and a line in the
  week-out reminder. It is a second `fare` checkout for one seat (`startBalanceCheckout`), settling
  through `setBookingPaymentIfNotFinal` from `deposit_paid` to `paid`. The desk can still take it.
  - **The balance is the list price less the fare the seat's receipts took** (`depositBalanceOf`,
    `src/db/money/seat-fare.ts`): checkouts, and the trip, course, e-learning and deposit lines of
    paid invoices. Gear, extras, tax and the shop's fee never reduce it, on the diver's page or at the
    desk. Where that fare is not certain (no recorded amount, a mixed payment, a package dive), no
    button shows and the desk collects. A mixed payment still shows the desk's own figure on the
    diver's page.
  - **Money for extras alone does not clear a required payment** (Aaron, 2026-12-23, issue 5534). A
    seat whose receipts hold only rental, nitrox, e-learning or other extra lines (`paidOnlyExtras`)
    still owes the payment to board and reads "Extras paid". E-learning still lowers the balance,
    but alone it never pays the seat, even where it is the only part priced. The desk can record the
    fare by hand beside the extra, also after part of the extra was refunded. Any
    trip, course or deposit line, checkout, hand payment, package dive or trip credit clears it. A
    refund that could have been for either part of a mixed receipt leaves the seat clear.
  - **A paid invoice makes a seat `paid` only when that fare reaches the list price** (amended
    2026-12-23). Otherwise the seat is `deposit_paid`, which still clears boarding. A seat already
    `paid` stays paid, and a seat with no list price reads `paid` once anything was paid toward the trip. An invoice settled at the counter
    shows the balance, but the desk collects it (`deskCollects`). A shop that invoices less than the
    price on purpose marks the seat Paid by hand, which adds to the counter money and never
    replaces it.
  - No button shows either while an open invoice bills the seat's fare: the amount still shows, and
    the desk collects it. An open invoice for anything else leaves the button.
  - **Two charges are refunded as two.** Stripe refuses a refund larger than its own charge, so
    `refundSeat` gives back one charge at a time, each with its own claim, key and entry. If the
    second fails the seat reads `partly_refunded` at what the shop still holds, and a retry takes
    only that. When the two do not add up to what the seat holds, nothing moves and staff decide.

### Provisional policy (H-20260724-payment-deposit-cancellation-refund remains open)

Deposits and cancellation windows are **off unless a shop sets them**. There is still no tax line,
no platform fee, and no automated refund. A shop's chosen deposit amount and cancellation window are
that shop's commercial terms; DiveDay ships no default value for either. These defaults — and the
choice to keep refunds manual — require H-20260724-payment-deposit-cancellation-refund sign-off before production money, recorded in
[human-decisions/](../../product/human-decisions/README.md#provisional-implementation-defaults--verify-before-production).

## Alternatives considered

- **Percentage deposit** (e.g. 25% of price) — scales with price but adds rounding rules and reads
  less concretely at checkout ("$45" vs "25%"). A flat per-diver amount is the simpler first slice;
  a percentage can layer on the same column shape later if shops ask.
- **Automated refund inside the window** — the highest-value version, but it moves real money on a
  finance- and safety-critical path (cancel → Stripe refund → seat freed → notify), needing its own
  failure-path design and `dive-domain-expert` review. Deferred; the declarative window is the
  honest, staff-run bridge that a later ADR can automate.
- **Store the deposit rule per shop, not per trip** — more ergonomic for a shop that always takes
  the same deposit, but price already lives per trip (`trips.price_cents`); putting deposit and
  window beside it keeps one place to reason about a trip's money. A shop-level default can be added
  later as a pre-fill without moving the source of truth.

## Consequences

- The best booking flow in the market can now take a deposit and state a cancellation policy — the
  last buyer objection the competitive analysis raised, with the shop's own account as merchant of
  record throughout and the safety-critical booking transaction untouched.
- Deposit is additive and fail-safe: an unpriced trip, no deposit, or a deposit ≥ price all behave
  exactly as before, and a Stripe outage still degrades to book-now-pay-later.
- `booking_payments` reaches `deposit_paid` by a real path for the first time; readiness already
  honored it, so no gate logic changed.
- H-20260724-payment-deposit-cancellation-refund's remaining questions (percentage deposits, automated refunds, tax, fees) now gate *pricing
  posture and money-movement automation*, not mechanism. Revisiting means adding a column or a
  refund path, not reworking checkout — the escape hatch stays cheap.
