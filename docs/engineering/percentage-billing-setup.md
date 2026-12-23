# Percentage billing setup

Complete the subscription billing setup in [manual actions](manual-actions.md) first.
This guide configures Stripe; source defaults alone do not enable collections.

```text
Enable percentage billing
    when     before accepting subscriptions on the default $0/month plus 1% offer; test mode first
    why      DiveDay computes the fee in cents from money recorded received by any payment method, net of linked reversals, excluding separately recorded tax, tips, pass-through fees and imported history. Stripe collects that fee via a Billing Meter, not a Connect application fee.
    run      Finish [10], retaining BILLING_STRIPE_PRICE_ID as the original $99 monthly price for flat subscriptions. It is still required even when the new offer has no monthly charge.
             In DiveDay's Stripe account, create a Billing Meter with sum aggregation, event name diveday_percent_fee, customer mapping stripe_customer_id and value field value.
             For each currency a percent-plan shop collects in, add a recurring monthly metered price in that currency to the DiveDay product, linked to that one meter, at one of Stripe's smallest units per unit: unit_amount 1 ($0.01, €0.01, ¥1; Rp 0.01 for IDR, which DiveDay reports in hundredths). This is one fee-cent per unit reported, NOT two cents per revenue-cent. A shop pays in its own currency, never converted (H-20261220-percent-fee-in-shop-currency).
             Configure the restricted billing key for the endpoints used by src/features/money/billing/stripe-billing.ts: Customers, Checkout Sessions and Customer Portal sessions write; Prices and Subscriptions read; Billing meter events write and meter event summaries read; Invoice Items and Invoices write (including reads) for a canceled shop's final month. Do not grant connected-account access.
             Set BILLING_STRIPE_PERCENT_PRICE_ID to the USD metered price_... id, BILLING_STRIPE_PERCENT_PRICE_IDS to the others as currency:price pairs (eur:price_...,jpy:price_...), and BILLING_STRIPE_PERCENT_METER_EVENT to diveday_percent_fee. A malformed or repeated pair counts as absent; a usd pair is ignored, since USD has its own variable.
             Set PRICING_MONTHLY_CENTS=0 and PRICING_BASIS_POINTS=100 explicitly, then redeploy. Both blank also select this default; setting only monthly cents makes the omitted percentage zero.
    store    Billing credentials in 1Password and .env.manual, deployed through .env.vercel. Keep test and live Stripe objects and keys separate.
    verify   In test mode, a non-demo owner's Billing page shows 1% and no monthly fee, and Add a card opens Checkout with only the metered price, in the shop's currency. Complete test Checkout and confirm the signed billing webhook records the subscription, its currency and terms. Repeat with a EUR and a JPY shop.
             Exercise the monthly close in staging with controlled eligible receipts: $1,000 net eligible volume produces a $10 statement, a meter value of 1000 fee-cent units, and a $10 usage charge, not $1,000. ¥100,000 produces a ¥1,000 statement and a meter value of 1000 on the JPY price. Check invoice timing and refunds before switching to live.
             The existing /api/cron/pricing-volume schedule closes months from the 2nd and retries daily until each is reported. Verify CRON_SECRET and scheduled invocations work, inspect failed reports, and confirm a canceled subscription's final month produces its invoice.
    if not   Without the meter event, or without a price for a shop's currency, that shop's percentage Checkout is disabled and its Billing page says billing for its plan is not turned on; closes still write its statements but report nothing. A configured key with insufficient Stripe permissions can still render Add a card, so a real test-mode checkout and close are required.
    note     Subscriber snapshots and hand-set deals retain their terms. No customers exist yet; there is no receipt backfill. Changing source defaults does not create Stripe resources or change deployed environment overrides.
```

## Receipt accounting checks

Use test-mode fixtures only. Do not run the setup against live accounts as part of source work.

- Record a cash deposit and a later balance in different shop-local months. Charge each amount
  once when recorded, never the unpaid booking value. Also take a Stripe deposit and then cash:
  the seat keeps its original capture pointer, and the manual-held amount contains only cash.
  Replaying a paid event must not replace that mixed balance. Route a mixed refund to staff,
  returning each portion by its original method rather than sending the combined amount to Stripe.
- Replay a paid Stripe event and an external settlement echo. The receipt creates one collection;
  its seat cascade creates none. Sell a package and redeem it: only its sale counts.
- Record an external partial return using the dedicated amount control. Its amount cannot exceed
  the manual-held portion; the provider pointer and online money remain untouched. Re-submit a
  stale version, enter zero or too much, and try as crew without refund rights: none changes money.
- Refund after a statement closes, then change the rate. The later fee credit uses the original
  rate and rounding. An empty month carries the credit, and a failed refund reverses it.
- Check a fully refunded invoice whose tax split was reduced to zero. A failed refund restores
  its original chargeable balance, not tax and pass-through money as billable revenue.
- Keep JPY, EUR and USD separate. A statement is reported on its own currency's price, and a
  final-month invoice is raised in its own currency. A statement in a currency with no price stays
  unreported. One in another currency than the shop's subscription (a shop that changed currency
  after subscribing, or a subscription Stripe has not named a currency for) is logged as
  `pricing_close.subscription_currency_mismatch` for a person and never converted.
- The percent plan's base fee is set in dollars and sold in the shop's currency at a fixed rate,
  rounded (H-20261223-base-fee-per-currency). With `PRICING_MONTHLY_CENTS=2900`, a EUR shop's
  Billing page and Checkout both show €27, and a JPY shop's both show ¥4,700.
- Missing exact settlement totals, missing enabled-tax evidence and contradictory totals hold
  the affected checkout, not the month: the close leaves it out and lists it in the statement's
  `held_checkouts`, and its amount is billed in the first close after its evidence is recorded; only
  a held checkout is carried, so free-period money in a closed month is never billed later
  (H-20261220-bill-held-receipts-later). Resolve source evidence; do not substitute the quote.
- Each statement records the UTC instants it covers (`covers_from`, `covers_to`), and the next
  month starts where the last one ended. After a shop changes its time zone between two closes, a
  receipt near the month boundary is billed exactly once, and later closes still run.
- A statement still unreported past the meter's 34-day window, with nothing ever sent for it, is
  billed once as a one-off invoice. One with an earlier send attempt is logged as
  `pricing_close.historical_invoice_required` for a person, since the meter may already hold part.
- Canceled subscriptions retain later refund credits. Settle unused credit with the shop rather
  than deleting it. Inspect `pricing_close.ended_subscription_adjustment` before any new charge.
- A 50,000-entry historical close bound fails visibly; it never returns a truncated fee. Add
  incremental checkpoints before a shop reaches that bound.
