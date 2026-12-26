# money

Getting paid and staying straight: checkouts, orders and invoices, refunds and disputes,
payouts, promos, and what DiveDay itself charges a shop.

## Owns

- Payments: `payments/` (Stripe and its webhook, server only), `payment-marks.ts`,
  `payment-disputes.ts`, `dispute-sheet/`, `refund-failures.ts`, `unattributed-refunds.ts`,
  `stripe-restricted.ts`, `payouts/`, `checkout-recovery/`, `checkouts-paid-after-close.ts`.
- Orders: `orders-index.ts`, `order-new-page.ts`, `order-detail-page.ts`, `order-header.ts`,
  `order-booking.ts`, `order-export.ts`, `local-orders.ts`, `invoice-door.ts`,
  `stale-package-invoices.ts`, `party-payment-receipt.ts`, `party-seat-checkout.ts`, `room-charges.ts`.
- What a trip earns and is owed: `trip-money/`, `departure-money.ts`, `owed.ts`, `trip-credit/`,
  `recorded-purchases/`, `bookkeeper/`.
- Promos: `trip-promos.ts`, `promos-page.ts`.
- DiveDay's own pricing and billing: `pricing-flags.ts`, `pricing-offer.ts`, `pricing-volume.ts`,
  `pricing-report.ts`, `fee-comparison.ts`, `billing/`, `billing-page.ts`, `shop-subscriptions.ts`.

## Does not own

The Stripe keys and client (`src/lib/money/payments/`), the collection ledger (`src/db/money/collection-ledger.ts`),
and the seat a payment is for (`bookings`).

## Invariants

- Every Stripe-mutating call carries an Idempotency-Key from a `payment_operation_intents` row
  written first; paid state comes only from Stripe, never a return URL; a payment status only
  moves forward and a cancelled booking is never paid, except that a failed refund puts `paid` back
  because the shop still holds the money, and a released package dive leaves `deposit_paid`,
  never `paid`, for the extras money the cancelled seat still holds (ADR 20260723-payment-operation-intents).
- A failed refund clears a seat only for what it covers: on a seat fully refunded first, the bounced
  part alone never counts as payment at boarding, and on a seat paid by package dives that have since
  gone back, a bounced extras refund leaves `deposit_paid`, never `paid`. Package dives pay a fare only
  when they cover every planned dive.
- A zero-decimal currency is never divided by 100 and a settled order keeps its currency; a refund
  automates only inside the stated window for a real Stripe payment, and anything else routes to
  staff; a replayed webhook repairs a partial write but never regresses a refund; a full refund
  records nothing held, and the payment trail keeps the captured amount.
- `netOfPercentDiscount` mirrors Stripe's rounding; a redemption counts once per paid checkout; a
  last-minute promo's `max_redemptions` is capped at the open seats.
- A local order charges no card and creates no provider invoice; it never clears a booking fare or
  grants package credit, and replays of one request UUID record nothing twice.
- The public offer (`pricing-offer.ts`) uses the same configured terms as billing; visitor cookies
  and headers never select pricing. `fee-comparison.ts` is USD-cent integer math, and each choice
  about Booking.com money leans toward the competitor.
- Recorded-collection statements (`pricing-volume.ts`) close serialized on the shop row and never
  change; a non-USD currency is stated separately, never converted.
