# H-20261223-base-fee-per-currency: What is the percent plan's monthly base fee in a currency other than dollars?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**How is the percent plan's base fee priced for a shop that does not collect in dollars?** The fee was a dollar amount and a Stripe subscription holds one currency, so a non-USD shop whose terms carried a base fee could not check out.

## Minimum outcome to record

One rule that prices the base fee in every currency a shop may choose, used by both the plan copy and Checkout.

## Outcome

**Decided 2026-12-23 (Aaron Buxbaum, in the project thread), accepting the recommendation on issue #5440:** "derive it from the USD amount at a fixed rate, rounded to a friendly number per currency, stored per currency so the plan copy and Checkout match. That needs no decision per shop and no new setting."

How it is held:

- `BASE_FEE_RATES` (`src/features/money/billing/base-fee.ts`) stores a fixed rate and a rounding step for each currency. `monthlyFeeIn` multiplies the dollar fee by the rate and rounds to the nearest step. A fee above zero is never less than one step, and dollars are left as they are.
- The Billing page and `checkoutSale` both read `monthlyFeeIn`, so the amount shown is the amount charged. A live subscription shows its fee in the currency Stripe sold it in.
- The dollar fee is still what `PRICING_MONTHLY_CENTS`, a hand-set deal and `shop_subscriptions.plan_monthly_cents` hold. The public pages show it in dollars.
- The flat plan is unchanged: it is sold in dollars to every shop.
- No three-decimal currency is offered to a shop. A new currency does not compile until it has a rate and a step.

### The rates

Fixed on 2026-12-23. All but EGP are the [European Central Bank reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html) of 2026-12-22, divided by that day's EUR 1 = USD 1.0690. The ECB publishes no EGP rate, so EGP is the midpoint of the Central Bank of Egypt's 53.86 buy and 54.00 sell on 2026-12-22, [as reported by News Minimalist](https://www.newsminimalist.com/articles/dollar-steady-against-egyptian-pound-in-banks-on-december-22-2026-1856f5f8).

| Currency | Per US dollar | Rounded to the nearest | $29 a month becomes |
| --- | --- | --- | --- |
| EUR | 0.9355 | 1 | 27 |
| GBP | 0.7821 | 1 | 23 |
| CAD | 1.4355 | 1 | 42 |
| AUD | 1.5396 | 1 | 45 |
| NZD | 1.8587 | 1 | 54 |
| MXN | 20.0315 | 10 | 580 |
| BRL | 5.6769 | 5 | 165 |
| THB | 34.0954 | 50 | 1,000 |
| IDR | 18,430.45 | 10,000 | 530,000 |
| PHP | 64.2254 | 50 | 1,850 |
| MYR | 4.1755 | 5 | 120 |
| SGD | 1.3011 | 1 | 38 |
| JPY | 161.6838 | 100 | 4,700 |
| EGP | 53.93 | 50 | 1,550 |
| ZAR | 17.8659 | 10 | 520 |
| ILS | 3.3508 | 5 | 95 |
| CHF | 0.865 | 1 | 25 |
| DKK | 6.9932 | 5 | 205 |
| NOK | 9.9242 | 10 | 290 |
| SEK | 10.529 | 10 | 310 |

The rates do not follow the market. Changing one is a price change: a subscription already sold keeps its Stripe amount, while the Billing page would show the new one, so the sold amount has to be stored first.

## Unblocks / follow-up

None.

Part of the [human decision log](README.md#decision-register).
