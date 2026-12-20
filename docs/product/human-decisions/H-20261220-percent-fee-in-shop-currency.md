# H-20261220-percent-fee-in-shop-currency: In which money is a non-dollar shop's percent fee billed?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**In which currency does a percent-plan shop that collects in euros, yen or any money but dollars pay its fee?** The monthly close skipped every non-USD statement, so such a shop ran free forever, and its Billing page told it in billing jargon that automatic billing for its currency was not configured.

## Minimum outcome to record

Whether the fee is billed in the shop's own currency or converted to dollars, and what the shop's Billing page says.

## Outcome

**Decided 2026-12-19 (Aaron Buxbaum, on issue #5105):** "(a) the shop's own currency. One Stripe Price per settlement currency, the fee billed in the shop's own currency, and the 'not configured' sentence removed from the shop's billing page." Recorded as an amendment to ADR [20261110-recorded-collections-own-billing](../../architecture/decisions/20261110-recorded-collections-own-billing.md).

How it is held:

- One Billing Meter and one metered price per currency on it: `BILLING_STRIPE_PERCENT_PRICE_ID` is the USD price and `BILLING_STRIPE_PERCENT_PRICE_IDS` lists the others (`eur:price_…,jpy:price_…`). Each price is one Stripe minor unit a unit, so the reported value is the fee in the statement's own minor units.
- Checkout sells the percent plan in the shop's currency (`checkoutSale`). A shop whose currency has no price is not sold the plan, and its Billing page says billing for its plan is not turned on yet, never that something is misconfigured.
- The webhook records the currency Stripe sold the subscription in (`shop_subscriptions.subscription_currency`). The close reports a statement only in that currency; any other stays unreported and is logged as `pricing_close.subscription_currency_mismatch` for a person. Nothing is converted.
- The percent plan's base fee stays a dollar amount (`monthlyCents`, shown in dollars). A subscription holds one currency, so a non-USD shop whose terms carry a base fee cannot check out until a per-currency base fee is decided.
- `pnpm billing:pricing-report` counts revenue and collection volume per currency, never summed.
- Rejected: (b) a monthly USD invoice item at the month-end exchange rate. It invents a dollar figure the shop never earned and shows the fee in money it does not take.

## Unblocks / follow-up

A per-currency base fee for the percent plan, if a non-USD shop is ever offered one.

Part of the [human decision log](README.md#decision-register).
