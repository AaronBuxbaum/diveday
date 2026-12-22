# 20260826-stripe-tax-is-opt-in-and-provider-owned — Calculate tax through Stripe Tax

- **Status:** Accepted
- **Date:** 2026-08-26
- **Issue:** [#959](https://github.com/aaronwittman/diveday/issues/959)

## Context

Shops need to support sales tax, VAT, and similar taxes without making DiveDay maintain a
jurisdiction and rate table. Tax must be visible to a diver at
checkout, retained as evidence, and separated from operating revenue in the monthly report. Some
shops handle tax outside DiveDay and need to leave the behavior off.

## Decision

Add an owner/manager-controlled, per-shop `tax_enabled` flag that defaults to false. When enabled,
booking Checkout sessions and staff invoices on the shop's connected Stripe account use Stripe Tax.

**Whether prices include tax is the shop's answer, and its default is where the shop is** (Aaron on
[#5110](https://github.com/AaronBuxbaum/diveday/issues/5110), 2026-12-19). Outside the US and Canada
a listed price includes tax (`tax_behavior=inclusive`): the diver pays the price listed and reads
"incl. VAT" beside it. In the US and Canada tax goes on top (`exclusive`). `shops.prices_include_tax`
holds only an answer that differs from the country's default, so a corrected address still decides; a
shop with no address yet goes by its currency. Each checkout and order snapshots `tax_inclusive`. An
included tax never raises what a checkout may settle for.

Stripe remains the authority for the calculated
amount and the connected account's Stripe Tax settings remain the authority for registrations and
jurisdictions; DiveDay stores the returned tax total and does not reproduce tax rules locally.

The connected account must also configure an appropriate taxable Stripe Tax preset or product tax
code before enabling the setting. DiveDay intentionally leaves line-item `tax_code` unset because
trip, rental, course, merchandise, and other lines may require different classifications.
`tax_behavior` controls presentation; it does not determine whether Stripe
classifies an item as taxable.

Checkout and invoice records snapshot whether tax was enabled and the tax amount Stripe reported.
Party Checkout tax is allocated to its booking rows so payment and reporting records remain
tenant-scoped and reconstructible. An order stores its invoice tax evidence and adjusts it in step
with partial or full refunds.

Post-trip tips remain a separate gratuity Checkout flow and do not inherit this booking/invoice
setting. The "all line items" scope here is the line items in booking Checkouts and staff invoices;
whether a gratuity is taxable is a separate legal and product decision.

The monthly report presents verified tax as its own line and subtracts it from net revenue. Imported
history has no Stripe Tax evidence and therefore contributes no fabricated tax amount. Turning tax
off changes future charges only; existing evidence remains unchanged.

## Alternatives considered

- **Maintain internal tax rate tables and jurisdiction rules** — rejected because rate rules change
  frequently across local jurisdictions and maintaining them internally would add massive compliance
  and maintenance overhead.
- **Tax on top everywhere** — the first version of this decision, dropped for #5110: in Europe,
  Australia and most dive destinations a consumer price must already hold the tax.
- **Require manual tax entry during checkout or invoicing** — rejected because automated provider-side
  calculation guarantees accuracy and consistency without burdening staff at point of sale.

## Consequences

- A diver sees Stripe's own tax line on a tax-enabled hosted Checkout page.
- Staff invoices use the same provider-calculated tax model as booking Checkout.
- Tax-enabled staff invoice creation collects the customer's billing location in the form and
  sends it to the connected Stripe Customer for validation; DiveDay does not persist a separate
  customer address.
- Shops that leave the setting off charge the listed price with no tax line.
- Tax setup, address collection, registrations, exemptions, and jurisdiction decisions stay in
  Stripe rather than becoming local configuration that could drift.
