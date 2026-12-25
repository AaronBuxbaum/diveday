# shop-setup

Starting and configuring a shop: sign-up, setup links, the first day, feature
switches, integrations, the website and embeds.

## Owns

- Starting: `shop-signup.ts`, `setup-links.ts`, `setup-request-receipts/`,
  `first-run.ts` (with `setup-facts.ts`, its reads and the hide), `first-day/`.
- Configuring: `features-page.ts`, `shop-contact-email.ts`, `shop-activity-page.ts`,
  `website-setup.ts`, `embed-settings-page.ts`, `shop-currency.ts` (the currency switch).
- Connecting: `integrations/`, `integration-backfill.ts`, `connections/`.

## Does not own

The feature switches and their coverage (`src/lib/shop-setup/shop-features.ts`, `src/lib/shop-setup/feature-coverage.ts`),
and the shop row (`src/db/shop-setup/shops.ts`).

## Invariants

- Setup links (ADR 20261009-single-use-setup-links) are stored only as a SHA-256 hash, expire
  after `SETUP_LINK_TTL_MS`, and are spent by a conditional update in the transaction that creates
  the shop; a bounce carries the token in an HttpOnly, SameSite=Strict cookie scoped to `/onboard`,
  never a URL; every bad link draws the same closed door.
- Integration delivery drains after the response (`after()`), never inline; a webhook is
  HMAC-SHA256 signed per shop; a Zapier hook URL is pinned to `hooks.zapier.com`.
- A new feature a shop could run without gets a switch, default on, or a written `core` reason in
  `src/lib/shop-setup/feature-coverage.ts`.
- The shop's currency is fixed once it holds money (a payment, an order, a checkout, a trip credit
  or a collection entry): `setShopCurrency` refuses the switch, so every stored amount is in the
  shop's one currency.
