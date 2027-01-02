/**
 * Every environment variable DiveDay reads, and the three facts about each one
 * that anything else needs to know: **who produces it**, **where it goes**, and
 * **whether being absent is legitimate**.
 *
 * This file exists because those facts used to live in four places that nothing
 * kept in agreement -- the key list in `.env.example`, the produced-here list in
 * `infra/lib/infra-stack.ts`, the may-be-overridden-locally sets in
 * `scripts/distribute-env.mjs`, and a growing pile of hand-written skip cases in
 * `scripts/check-env.mjs`. `PLACES_AWS_ACCESS_KEY_ID` was in three of them and
 * missing from the fourth, so a key typed into `.env.local` by hand outlived
 * every later deploy, rode into Vercel Production, and left the deployed address
 * lookup signing with an access key AWS had never issued for a week
 * (ADR 20260812-env-provenance-registry).
 *
 * Plain `.mjs` rather than TypeScript because all three consumers must import
 * it: the `scripts/*.mjs` tooling runs under bare `node`, `infra/` is a separate
 * CDK app with its own tsconfig, and `src/` is the Next application. Types come
 * from inference -- `ENV_GROUPS` is `const`-asserted in JSDoc, so `ENV_KEYS` is
 * the union of key names `readEnv` (src/lib/platform/env.ts) accepts.
 *
 * ## Adding a variable
 *
 * Add it to a group here and nothing else. `.env.example` is generated from
 * this file, the credentials secret is generated from that, the three target
 * files are generated from the secret plus `.env.manual`, and `pnpm check:repo env`
 * reads the same rows. `pnpm check:repo` fails if `.env.example` has drifted.
 */

/**
 * Who produces a value.
 *
 * - `stack` -- `infra/lib/infra-stack.ts` mints or names it. There is no local
 *   override, deliberately: an IAM access key is not a preference, and a
 *   private copy is a stale copy waiting to happen.
 * - `derived` -- `scripts/distribute-env.mjs` computes it from `APP_SECRET_SEED`
 *   through HKDF. Stack-produced by another name.
 * - `manual` -- no system can mint it. A human pastes it from a third-party
 *   console or 1Password. These, and only these, are what `.env.manual` holds.
 * - `harness` -- the test and dev harness sets it: Playwright on the servers it
 *   starts (`playwright.config.ts`, `e2e/servers.ts`), the unit-test setup, or a
 *   local run. Nobody supplies it, it goes to no target, and a deployment
 *   carrying it is misconfigured, so these rows are `forbiddenInProduction`.
 * - `override` -- the value is compiled into the code that reads it, and the
 *   variable only overrides it for a fork or a self-hosted instance (the origin,
 *   the SES sender, the Connect client id, the Sentry DSN and cron monitor
 *   slugs). It goes to no target.
 * - `platform` -- Node, Next, Vercel, GitHub Actions or the test setup sets it.
 *   Nobody supplies it, it goes to no target, and `.env.example` leaves it out.
 *
 * Every key `src/` reads has a row: `readEnv` and `Environment`
 * (src/lib/platform/env.ts) take only these keys, and Biome's `processEnv` rule
 * keeps `process.env` out of the rest of `src/`, so this file answers for the
 * whole configuration surface, including what nobody supplies.
 *
 * There used to be a fourth, `constant`: a non-secret identifier of DiveDay's
 * own, checked in here and carried through Secrets Manager to Vercel on every
 * deploy. Five keys held it -- the public origin, the SES sender, the Stripe
 * Connect client id, the Sentry DSN, and reg-suit's GitHub client id -- and
 * what they had in common is that this repository already knew every one of
 * them. The deployment was being told a value it could have read.
 *
 * That round trip was not free. The sender's address contains a space, so it
 * had to be written quoted, and the quotes arrived at SES as part of the
 * address: every production email failed for an unknown stretch while dev, CI,
 * and the tests stayed green (issue #517). So those values moved into the code
 * that reads them, behind `src/lib/platform/configured.ts`, and their variables survive
 * only as overrides for a fork or a self-hosted instance: `override` rows,
 * which name the variable and go nowhere.
 *
 * A value this repository knows is never distributed: no target carries an
 * `override` row. That is the rule, not an accident of the five being gone.
 */

/**
 * Which seam a group configures: the vendor or external system behind it, as a
 * kebab-case id (`ses`, `stripe-connect`, `sentry`), or null for DiveDay's own
 * setting with no vendor behind it. Every group names one, so a vendor is
 * findable from its configuration (issue #2778).
 */

/**
 * Where a value is sent. `local` is the generated `.env.local` a dev run reads,
 * `vercel` the deployed environment, `github` the Actions secrets the visual
 * suite needs. A value appears in a target only if that target consumes it --
 * `APP_SECRET_SEED` never leaves a workstation, and the `REG_SUIT_*` credentials
 * are CI's, not the application's.
 */

/**
 * Whether being absent is legitimate. Every row says what its absence switches
 * off (`absent`), and for nearly all of them that is a supported state -- a
 * local run has no Stripe account and nowhere to ship logs. A row marked
 * `requiredInProduction: true` is the exception: its absence from a production
 * deployment is a security gap, not a feature turned off, so
 * `pnpm check:repo env` refuses it when run with VERCEL_ENV=production.
 * `forbiddenInProduction: true` is the mirror image: a value whose *presence*
 * in production is the gap, refused by the same check.
 */

const LOCAL = ["local"];
const VERCEL = ["vercel"];
const LOCAL_AND_VERCEL = ["local", "vercel"];
const LOCAL_AND_GITHUB = ["local", "github"];
const NOWHERE = [];

export const ENV_GROUPS = /** @type {const} */ ([
  {
    seam: null,
    doc: [
      "Incident brake for offline sync on this serving revision only. It does not",
      "drain old or in-flight writers or make a database restore safe.",
    ],
    keys: [
      {
        key: "DIVEDAY_OFFLINE_SYNC_PAUSED",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "offline sync runs normally; the restore cutover stop still applies",
      },
    ],
  },
  {
    seam: "apple-wallet",
    doc: [
      "Native departure passes (ADR 20261110-native-wallet-passes). Human credentials tracked in #4208; incomplete credentials leave this platform off.",
    ],
    keys: [
      {
        key: "APPLE_PASS_TYPE_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "native Apple Wallet stays dark; the saved arrival card remains available",
      },
      {
        key: "APPLE_TEAM_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "native Apple Wallet stays dark; the saved arrival card remains available",
      },
      {
        key: "APPLE_PASS_CERTIFICATE_PEM",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "native Apple Wallet stays dark; the saved arrival card remains available",
      },
      {
        key: "APPLE_PASS_KEY_PEM",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "native Apple Wallet stays dark; the saved arrival card remains available",
      },
      {
        key: "APPLE_PASS_KEY_PASSPHRASE",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "unencrypted Apple signing keys need no passphrase",
      },
    ],
  },
  {
    seam: "google-wallet",
    doc: [
      "Native departure passes (ADR 20261110-native-wallet-passes). Human credentials tracked in #4208; incomplete credentials leave this platform off.",
    ],
    keys: [
      {
        key: "GOOGLE_WALLET_ISSUER_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "native Google Wallet stays dark; the saved arrival card remains available",
      },
      {
        key: "GOOGLE_WALLET_SERVICE_ACCOUNT_JSON",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "native Google Wallet stays dark; the saved arrival card remains available",
      },
    ],
  },

  {
    seam: "neon",
    doc: [
      "Production only. Vercel's Neon integration injects these automatically into",
      "the deployed environment; nothing to set by hand there. Only fill this in if",
      "you're pointing a local run at a real Neon database on purpose.",
      "",
      "DATABASE_URL is the pooled (PgBouncer) connection used at request time",
      "(src/db/client.ts). If set manually, use sslmode=verify-full; the app",
      "normalizes legacy sslmode=require/prefer/verify-ca values to that explicit",
      "mode at runtime and during migrations. DATABASE_URL_UNPOOLED is the direct",
      "connection used for schema migrations (`pnpm db:migrate`), since DDL over a",
      "transaction-mode pooler is unreliable; it falls back to DATABASE_URL.",
      "The three DATABASE_POOL_* values tune the request-time pool for load testing",
      "or a different plan; each falls back to a default in src/lib/platform/db-pool-config.ts.",
    ],
    keys: [
      {
        key: "DATABASE_URL",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "a local run falls back to an embedded PGlite database, auto-migrated and auto-seeded",
      },
      {
        key: "DATABASE_URL_UNPOOLED",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "migrations fall back to DATABASE_URL",
      },
      {
        key: "DATABASE_POOL_MAX",
        from: "manual",
        targets: VERCEL,
        absent: "the pool size is src/lib/platform/db-pool-config.ts's default",
      },
      {
        key: "DATABASE_POOL_IDLE_TIMEOUT_MS",
        from: "manual",
        targets: VERCEL,
        absent: "as DATABASE_POOL_MAX",
      },
      {
        key: "DATABASE_POOL_CONNECTION_TIMEOUT_MS",
        from: "manual",
        targets: VERCEL,
        absent: "as DATABASE_POOL_MAX",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Required in production (NextAuth fails loudly without it there); dev/test",
      "fall back to a hardcoded non-production secret. Derived from APP_SECRET_SEED",
      "below. Do not generate or rotate it alone.",
    ],
    keys: [{ key: "AUTH_SECRET", from: "derived", targets: LOCAL_AND_VERCEL }],
  },
  {
    seam: null,
    doc: [
      "Dedicated signing keys for three bearer-token families, each optional. Unset,",
      "recap links (src/lib/after-the-dive/recap-links.ts) and buddy links (src/features/bookings/buddy-tokens.ts)",
      "sign with a key derived from AUTH_SECRET, and the waiver integrity seal",
      "(src/lib/waivers/waiver-integrity.ts) signs with AUTH_SECRET itself. So rotating",
      "AUTH_SECRET with these unset breaks every recap and buddy link in flight and",
      "makes every sealed waiver verify as invalid. Setting or changing one later has",
      "the same effect on what it signs. Waiver/course evidence can retain its original",
      "verification keys with WAIVER_INTEGRITY_KEYS; see the evidence key rotation runbook.",
    ],
    keys: [
      {
        key: "RECAP_LINK_SECRET",
        from: "manual",
        targets: VERCEL,
        absent: "recap links sign with a key derived from AUTH_SECRET",
      },
      {
        key: "BUDDY_LINK_SECRET",
        from: "manual",
        targets: VERCEL,
        absent: "buddy links sign with a key derived from AUTH_SECRET",
      },
      {
        key: "WAIVER_INTEGRITY_SECRET",
        from: "manual",
        targets: VERCEL,
        absent: "waiver integrity seals sign with AUTH_SECRET",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Optional evidence-signing key registry: JSON with active key ID and keys object.",
      "IDs are stable; new secrets at least 32 characters. Retain old IDs to verify old seals.",
      "For untagged seals, retain the exact original secret under legacy (any original length).",
      "The active ID cannot be legacy. Invalid configuration fails closed. Never bulk",
      "re-seal evidence to rotate a key. See docs/engineering/evidence-key-rotation.md.",
    ],
    keys: [
      {
        key: "WAIVER_INTEGRITY_KEYS",
        from: "manual",
        targets: VERCEL,
        absent: "existing evidence signs and verifies with WAIVER_INTEGRITY_SECRET or AUTH_SECRET",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Booking links (readiness, confirm, claim, handoff, course forms) are the row",
      "id plus an HMAC tag (src/lib/bookings/booking-link-token.ts, ADR",
      "20261104-derived-booking-link-tokens). Each value is v<n>:<secret>, n from 2 to 9,",
      "the secret at least 32 bytes and never AUTH_SECRET itself; unset, links sign as",
      "version 1 under a key derived from AUTH_SECRET. To rotate, move the current value",
      "into BOOKING_LINK_SECRET_PREVIOUS (verify only) and set a new one with n one higher;",
      "links under any version dropped from both stop working. Version 1 verifies only",
      "while BOOKING_LINK_SECRET_PREVIOUS is unset, so the first rotation retires it",
      "without rotating AUTH_SECRET.",
    ],
    keys: [
      {
        key: "BOOKING_LINK_SECRET",
        from: "manual",
        targets: VERCEL,
        absent: "booking links sign as version 1, with a key derived from AUTH_SECRET",
      },
      {
        key: "BOOKING_LINK_SECRET_PREVIOUS",
        from: "manual",
        targets: VERCEL,
        absent: "the current key and version 1 verify",
      },
    ],
  },
  {
    seam: "ses",
    doc: [
      "Transactional email through AWS SES (ADR 20260803-ses-sole-email-provider,",
      "superseding 20260802-ses-adapter-and-webhook). The friendly sender name is",
      'supported (for example, "Blue Mantis <bookings@ses.dive.day>"). Keep all four',
      "values server-only -- none may use a NEXT_PUBLIC_ prefix. Credentials belong to",
      "the diveday-ses-sender IAM user, never the cdk-deployer or reg-suit-bot ones.",
      "Also requires the AWS-side production-access request and DKIM DNS verification",
      "for ses.dive.day -- see docs/engineering/infrastructure-runbook.md. SES_AWS_REGION",
      "is its own value rather than the estate's region: the sandbox is per region, so",
      "mail keeps its own stack and its own constant even while the two agree (ADR",
      "20260910-one-region-in-us-east-2).",
    ],
    keys: [
      {
        key: "SES_AWS_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "no mail is sent",
      },
      {
        key: "SES_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "no mail is sent",
      },
      {
        key: "SES_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "no mail is sent",
      },
      {
        key: "SES_FROM_EMAIL",
        from: "override",
        targets: NOWHERE,
        absent: "mail is sent from the sender compiled into src/lib/platform/configured.ts",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Where the two operational alerts land -- a shop created (operator_alert new_account)",
      "and someone tried the live demo (operator_alert demo_started), ADR",
      "20260805-demo-try-alerts. Not a secret: an address, not a credential.",
    ],
    keys: [
      {
        key: "OPS_ALERT_EMAIL",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "both alerts go to the ALERT_EMAIL mailbox in src/lib/platform/platform-mail.ts, which is the right answer for every deployment that *is* DiveDay. Only a fork, a staging deploy, or a self-hosted instance has one to set",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Who reads the founder's Monday digest: last week's north star, demo entries",
      "and set-up requests by source, and shops stalled between activation steps",
      "(ADR 20261007-founder-metrics). A person's address, not a shared mailbox,",
      "which is why it is configuration rather than a constant. Not a secret. The same",
      "address, once confirmed on its own DiveDay login, is the only one that opens /platform.",
    ],
    keys: [
      {
        key: "FOUNDER_DIGEST_EMAIL",
        from: "manual",
        // Vercel only: the cron that sends it runs there, and a workstation has
        // no business mailing the founder a digest of its dev database.
        targets: VERCEL,
        absent:
          "the nightly founder-metrics run still computes and logs the numbers, but no digest is sent and nobody can open /platform",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "The founder's demo-quiet key (ADR 20260805-demo-try-alerts, amendment",
      "2026-10-09). Opening /api/demo/quiet?key=<this value> once in a browser",
      "marks it as the founder's, so a demo he opens from it sends no alert. It",
      "opens nothing else: shops are created through single-use setup links (ADR",
      "20261009-single-use-setup-links), never a standing key. Any long random",
      "string (openssl rand -base64 32); change it to unmark every browser. Keys",
      "shorter than 24 characters, and the dev key written in this repository,",
      "are ignored.",
    ],
    keys: [
      {
        key: "DEMO_QUIET_KEY",
        from: "manual",
        // Vercel only: a dev run has its own fallback, and the production key
        // has no business in every workstation's generated .env.local.
        targets: VERCEL,
        absent:
          "no browser can be marked, so every demo try alerts the founder. A dev run falls back to a fixed non-production key",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "The demo sign-in switch (ADR 20260724-per-visitor-demo-shops; read in",
      "src/lib/demo/demo-bypass.ts). Unset, the shared demo password signs in to a demo",
      "shop's staff accounts, and only a demo shop's. `off` turns that off for a",
      "deployment that should never have a demo tenant (a self-hosted install, a",
      "compliance-scoped environment); `on` turns it back on. Anything else is read",
      "as off, so a typo never reads as consent. DEMO_SHOP_TTL_DAYS and",
      "DEMO_SHOP_MAX_LIVE bound the per-visitor demo shops: how long one may sit idle",
      "before the nightly reaper clears it, and how many may exist at once.",
    ],
    keys: [
      {
        key: "DIVEDAY_DEMO_BYPASS",
        from: "manual",
        targets: VERCEL,
        absent: "the demo bypass is on",
      },
      {
        key: "DEMO_SHOP_TTL_DAYS",
        from: "manual",
        targets: VERCEL,
        absent:
          "a minted demo shop is reaped after 7 days without a sign-in or staff input (a non-positive or non-numeric value reads as unset)",
      },
      {
        key: "DEMO_SHOP_MAX_LIVE",
        from: "manual",
        targets: VERCEL,
        absent:
          "at most 200 minted demo shops exist at once (a non-positive or non-numeric value reads as unset)",
      },
    ],
  },
  {
    seam: "ses",
    doc: [
      "SNS topic ARN for /api/webhooks/ses (SesEventNotificationsTopicArn output).",
      "Verified messages whose own TopicArn doesn't match this are rejected even if",
      "correctly signed, so a differently-sourced SNS message can't be replayed here.",
    ],
    keys: [
      {
        key: "SES_SNS_TOPIC_ARN",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "delivery events are not accepted",
      },
    ],
  },
  {
    seam: "ses-inbound",
    doc: [
      "Mail divers send back (ADR 20260907-two-way-inbox). SES's receipt rule stores",
      "each message in the inbound bucket and publishes a notification to its own",
      "SNS topic; /api/webhooks/email-inbound verifies the envelope, reads the",
      "object with the SES sender's own credentials (the stack grants that user",
      "s3:GetObject on this one bucket), and files it on the diver's record. The",
      "receiving domain is compiled in (inbound.ses.dive.day, under the sending",
      "identity so it needs no second verification); EMAIL_INBOUND_DOMAIN is an",
      "override for a fork, and set *empty* it switches the reply-to address off,",
      "leaving the confirmed front-desk Reply-To in place.",
    ],
    keys: [
      {
        key: "EMAIL_INBOUND_SNS_TOPIC_ARN",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "replies to DiveDay email are not received; the webhook answers 503",
      },
      {
        key: "EMAIL_INBOUND_S3_BUCKET",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "replies to DiveDay email are not received; the webhook answers 503",
      },
      {
        key: "EMAIL_INBOUND_DOMAIN",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "the compiled default inbound.ses.dive.day is the reply-to domain, which is right for every deployment that *is* DiveDay",
      },
    ],
  },
  {
    seam: "stripe-connect",
    doc: [
      "Stripe Connect: shops bring their own Standard Stripe account (ADR",
      "20260719-stripe-connect-orders). STRIPE_SECRET_KEY is the *platform* account's",
      "secret key -- once a shop completes OAuth this key acts on its behalf via a",
      "Stripe-Account header, so no per-shop credential is stored.",
      "The Connect client id that pairs with this key is compiled in",
      "(CONNECT_CLIENT_ID in src/lib/money/payments/connect.ts) rather than deployed;",
      "register the /api/stripe/connect/callback URL on DiveDay's own origin there as",
      "the single redirect URL for every shop. STRIPE_WEBHOOK_SECRET signs /api/webhooks/stripe,",
      'configured against that URL with "listen to events on Connected accounts"',
      "enabled, for invoice.paid, invoice.voided, invoice.payment_failed,",
      "checkout.session.completed, checkout.session.async_payment_succeeded,",
      "checkout.session.async_payment_failed, checkout.session.expired, account.updated,",
      "account.application.deauthorized, charge.refunded, charge.refund.updated,",
      "charge.dispute.created, charge.dispute.updated, charge.dispute.closed (ADR",
      "20261009-stripe-reversals-reach-diveday; charge.refund.updated is issue #2291),",
      "payout.paid, payout.failed and payout.canceled (ADR 20261012-payouts-reach-diveday).",
      "Keep the two secrets in 1Password. They never enter the AWS",
      "credentials secret -- they reach Vercel from .env.manual.",
    ],
    keys: [
      {
        key: "STRIPE_SECRET_KEY",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "the connect button and order creation report not_configured",
      },
      {
        key: "STRIPE_WEBHOOK_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          'orders work but paid/void status only updates via the manual "Refresh status" action',
      },
      {
        key: "STRIPE_CONNECT_CLIENT_ID",
        from: "override",
        targets: NOWHERE,
        absent:
          "Connect onboarding uses the client id compiled into src/lib/platform/configured.ts",
      },
    ],
  },
  {
    seam: "stripe-connect",
    doc: [
      "The canonical demo shop's Stripe test-mode connection (ADR",
      "20261009-demo-test-mode-payments). STRIPE_DEMO_ACCOUNT_ID is an acct_ id",
      "connected to the platform in test mode; STRIPE_DEMO_SECRET_KEY is the",
      "platform's test-mode key (sk_test_ or rk_test_ only, anything else is",
      "refused). With both set, the demo's public trip pages take a card at",
      "booking through the normal checkout, and every call about that account uses",
      "the test key, never STRIPE_SECRET_KEY. STRIPE_TEST_WEBHOOK_SECRET signs a",
      "test-mode endpoint at /api/webhooks/stripe listening to connected accounts;",
      "on a live platform its events are acted on only for the demo's account.",
      "Keep them in 1Password; they reach Vercel from .env.manual.",
    ],
    keys: [
      {
        key: "STRIPE_DEMO_ACCOUNT_ID",
        from: "manual",
        targets: VERCEL,
        absent: "the demo books without payment, as a shop with no Stripe account does",
      },
      {
        key: "STRIPE_DEMO_SECRET_KEY",
        from: "manual",
        targets: VERCEL,
        absent:
          "the demo is not connected; a demo account id set without it gets no key at all, never the live one",
      },
      {
        key: "STRIPE_TEST_WEBHOOK_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "test-mode checkouts (the demo's, or a test-mode deployment's) are not confirmed by webhook",
      },
    ],
  },
  {
    seam: "stripe-billing",
    doc: [
      "DiveDay's own subscription billing: what a shop pays DiveDay, on DiveDay's own",
      "Stripe account (ADR 20261007-subscription-billing). Deliberately separate from the",
      "STRIPE_* Connect keys above, which move divers' money to shops: a restricted key",
      "here (Customers, Checkout Sessions, Customer Portal sessions: write) cannot touch a",
      "connected account. BILLING_STRIPE_WEBHOOK_SECRET signs /api/webhooks/billing,",
      "configured on the account itself (not Connected accounts) for",
      "checkout.session.completed, customer.subscription.created/updated/deleted and",
      "invoice.paid. BILLING_STRIPE_PRICE_ID is the one recurring monthly price. All three",
      "or none: until every one is set, Settings > Billing says billing is not turned on",
      "and the webhook answers 503. The steps are in docs/engineering/manual-actions.md",
      "(stripe-billing-setup). Keep them in 1Password; they reach Vercel from .env.manual.",
    ],
    keys: [
      {
        key: "BILLING_STRIPE_SECRET_KEY",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "Settings > Billing says billing is not turned on yet; nothing is charged",
      },
      {
        key: "BILLING_STRIPE_WEBHOOK_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "billing counts as not turned on; /api/webhooks/billing answers 503 so Stripe keeps retrying",
      },
      {
        key: "BILLING_STRIPE_PRICE_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "billing counts as not turned on; there is nothing to subscribe to",
      },
    ],
  },
  {
    seam: "stripe-billing",
    doc: [
      "The public pricing offer: monthly fee plus a share of card money collected",
      "through DiveDay. PRICING_MONTHLY_CENTS 0-100000; PRICING_BASIS_POINTS 0-1000",
      "(100 is 1%). An unset or blank component keeps its own default: $0/month and",
      "1%, so PRICING_MONTHLY_CENTS=0 alone leaves the 1% in place. Only an explicit",
      "PRICING_BASIS_POINTS=0 turns the percent off. One invalid value refuses the whole offer",
      "and restores the default. Edit the values and redeploy to change the offer.",
      "A subscriber keeps the numbers Checkout sold it whatever these say later.",
      "BILLING_STRIPE_PERCENT_METER_EVENT is a Stripe Billing Meter's event name, and",
      "each currency's metered price on it is one Stripe minor unit a unit ($0.01, 1 yen).",
      "BILLING_STRIPE_PERCENT_PRICE_ID is the USD price; BILLING_STRIPE_PERCENT_PRICE_IDS",
      "lists the others as currency:price pairs, comma-separated (eur:price_...,jpy:price_...).",
      "A malformed or repeated pair counts as absent. A shop whose currency has no price",
      "cannot take the percent plan: its Billing page says billing for its plan is not",
      "on, and the monthly close writes its statements but reports nothing.",
    ],
    keys: [
      {
        key: "PRICING_MONTHLY_CENTS",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "zero monthly fee",
      },
      {
        key: "PRICING_BASIS_POINTS",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "1%, whether or not PRICING_MONTHLY_CENTS is set",
      },
      {
        key: "BILLING_STRIPE_PERCENT_PRICE_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "USD shops cannot take the percent plan; their Billing page offers no button",
      },
      {
        key: "BILLING_STRIPE_PERCENT_PRICE_IDS",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "only USD shops can take the percent plan",
      },
      {
        key: "BILLING_STRIPE_PERCENT_METER_EVENT",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "the percent plan cannot be sold yet, and no month's fee is reported to Stripe",
      },
    ],
  },
  {
    seam: null,
    doc: [
      'The home hero\'s one line for a diver ("Booked a dive? Find your booking").',
      "It opens /find-your-booking, which is empty until a shop is listed, so the",
      "line stays hidden unless this is exactly 1. Set it once a shop is listed.",
    ],
    keys: [
      {
        key: "HOME_DIVER_DOOR",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "the home hero carries no line for a diver; /find-your-booking keeps its address",
      },
    ],
  },
  {
    seam: "appsync-events",
    doc: [
      "Instant changes on open boat screens through AWS AppSync Events (ADR",
      "20270102-live-channel-appsync). The AWS app stack sets it on the app it runs,",
      "which signs with its own role. The API's HTTP domain, with no scheme.",
    ],
    keys: [
      {
        key: "LIVE_EVENTS_HOST",
        from: "platform",
        targets: NOWHERE,
        absent: "open boat screens learn of a change from their five-second check alone",
      },
    ],
  },
  {
    seam: "sns-sms",
    doc: [
      "Courtesy SMS reminders through AWS SNS (ADR 20260802-sns-sms-adapter). A",
      "distinct IAM user from SES_AWS_* (least privilege: sns:Publish only).",
      "SNS_SENDER_ID is an optional alphanumeric sender label, not supported in every",
      "country (notably the US).",
    ],
    keys: [
      {
        key: "SNS_AWS_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "SMS reports not_configured rather than sending",
      },
      {
        key: "SNS_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "SMS reports not_configured rather than sending",
      },
      {
        key: "SNS_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "SMS reports not_configured rather than sending",
      },
      {
        key: "SNS_SENDER_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "messages carry the carrier's default sender",
      },
    ],
  },
  {
    seam: "amazon-location",
    doc: [
      "Amazon Location Service, for the settings address type-ahead (ADR",
      "20260804-aws-location-address-lookup). Server-side only -- there is no browser",
      "key, so nothing to referrer-restrict. Its own IAM user rather than the",
      "SES/SNS ones (least privilege: geo-places:Autocomplete and nothing else).",
    ],
    keys: [
      {
        key: "PLACES_AWS_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "the address card is exactly the five text boxes it has always been",
      },
      {
        key: "PLACES_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "the address card is exactly the five text boxes it has always been",
      },
      {
        key: "PLACES_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "the address card is exactly the five text boxes it has always been",
      },
    ],
  },
  {
    seam: "web-push",
    doc: [
      "Web Push for manifest changes (ADR 20260804-manifest-web-push). A VAPID keypair",
      "(`npx web-push generate-vapid-keys`) and a mailto: or https: contact the push",
      "service can reach. All three or none: a partial set reads as unset. Keep the",
      "private key in 1Password; rotating the pair orphans every existing subscription.",
    ],
    keys: [
      {
        key: "VAPID_PUBLIC_KEY",
        from: "manual",
        targets: VERCEL,
        absent: "the push opt-in does not render and no manifest change is pushed",
      },
      {
        key: "VAPID_PRIVATE_KEY",
        from: "manual",
        targets: VERCEL,
        absent: "as VAPID_PUBLIC_KEY",
      },
      {
        key: "VAPID_SUBJECT",
        from: "manual",
        targets: VERCEL,
        absent: "as VAPID_PUBLIC_KEY",
      },
    ],
  },
  {
    seam: "sns-sms",
    doc: [
      "SMS delivery receipts (ADR 20260802-sms-delivery-receipts). SNS has no",
      "delivery webhook for a direct-to-phone Publish -- receipts go to CloudWatch",
      "Logs -- so an AWS-side forwarder republishes each one to this topic, which",
      "/api/webhooks/sms verifies with the same SNS envelope check the SES webhook",
      "uses. SmsDeliveryReceiptsTopicArn from the CDK stack.",
    ],
    keys: [
      {
        key: "SMS_SNS_TOPIC_ARN",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "the endpoint answers 503 and sends still work; only the outcome is unknown",
      },
    ],
  },
  {
    seam: "whatsapp",
    doc: [
      "WhatsApp via Meta Embedded Signup (ADR 20260802-whatsapp-embedded-signup,",
      "docs/engineering/whatsapp-cloud-api-runbook.md). DiveDay's own Meta app, not a",
      "shop's: every shop's WhatsApp Business Account is subscribed to it, which is",
      "what lets one webhook endpoint verify every shop's delivery events.",
      "META_WHATSAPP_WEBHOOK_VERIFY_TOKEN is any string you also enter in Meta's",
      "webhook configuration; it only guards the one-time subscription handshake.",
    ],
    keys: [
      {
        key: "META_APP_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          'the settings page shows "coming soon" and no shop can connect -- Embedded Signup requires Meta app review and business verification first',
      },
      {
        key: "META_APP_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as META_APP_ID",
      },
      {
        key: "META_WHATSAPP_SIGNUP_CONFIG_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as META_APP_ID",
      },
      {
        key: "META_WHATSAPP_WEBHOOK_VERIFY_TOKEN",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as META_APP_ID",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Encryption key for secrets DiveDay stores: each staffer's two-factor secret and",
      "recovery codes, each shop's WhatsApp access token and connector credentials, and",
      "queued notifications (ADR 20260802-whatsapp-cloud-api-per-shop). Derived from",
      "APP_SECRET_SEED. Never rotate it in one step: put the old value in",
      "SECRET_ENCRYPTION_KEY_PREVIOUS first, which opens what the old key sealed while the",
      "new one seals everything written from then on. The rotation runbook is in",
      "docs/engineering/infrastructure-runbook.md. A production deploy without it fails",
      "at build (`pnpm check:repo env` under VERCEL_ENV=production); previews are not asked.",
    ],
    keys: [
      {
        key: "SECRET_ENCRYPTION_KEY",
        from: "derived",
        targets: LOCAL_AND_VERCEL,
        requiredInProduction: true,
        absent:
          "every staffer who turned on two-factor is locked out: sign-in demands the second " +
          "factor, and neither the authenticator code nor a recovery code can be checked without " +
          "this key. Two-factor cannot be turned on, the WhatsApp settings page says so and " +
          "refuses to store anything, a waiver link is " +
          "minted fresh on every send instead of the diver being handed the one they already have, " +
          "and the notification retry queue stores nothing and drains nothing -- a send the provider " +
          "refuses transiently is dropped rather than retried (notification.queue_seal_unavailable). " +
          "Rotating it without SECRET_ENCRYPTION_KEY_PREVIOUS has the same lockout, and rows " +
          "already queued under the old key are parked as sealed_payload_unreadable and not re-sent.",
      },
      {
        key: "SECRET_ENCRYPTION_KEY_PREVIOUS",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "no rotation is in progress, and only SECRET_ENCRYPTION_KEY opens anything. Remove it " +
          "only once every two-factor account has signed in since the rotation (each secret is " +
          "re-sealed then) and has replaced recovery codes issued before it: those stay hashed " +
          "under this key, and stop working when it goes.",
      },
    ],
  },
  {
    seam: "cloudwatch-logs",
    doc: [
      "Structured-log shipping to CloudWatch Logs (ADR 20260806-cloudwatch-log-shipping,",
      "docs/engineering/cloudwatch-observability-runbook.md). Every line src/lib/platform/log.ts",
      "already writes to stdout is also buffered and sent to CLOUDWATCH_LOG_GROUP,",
      "where it stays queryable for a month and where the metric filters in",
      "infra/lib/observability.ts count the codes worth alarming on. Its own IAM user",
      "(least privilege: CreateLogStream and PutLogEvents on that one group, no read",
      "access to any of it). All four or nothing -- a partial set reads as unset.",
    ],
    keys: [
      {
        key: "CLOUDWATCH_AWS_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent:
          "the console line is unchanged and nothing is shipped -- the normal state locally, where there is nowhere to ship to and a developer's own stdout should not reach the production log group",
      },
      {
        key: "CLOUDWATCH_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as CLOUDWATCH_AWS_REGION",
      },
      {
        key: "CLOUDWATCH_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as CLOUDWATCH_AWS_REGION",
      },
      {
        key: "CLOUDWATCH_LOG_GROUP",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as CLOUDWATCH_AWS_REGION",
      },
    ],
  },
  {
    seam: "cloudwatch-rum",
    doc: [
      "Amazon CloudWatch RUM -- real-user session, geography, and device context to go",
      "with the Core Web Vitals metrics (ADR 20260806-cloudwatch-rum-and-vitals). All",
      "five are NEXT_PUBLIC_ because the browser is the only consumer, and none is a",
      "secret: the Cognito identity pool hands the same credential to every visitor",
      "and it can do exactly one thing, rum:PutRumEvents on one app monitor.",
      "NEXT_PUBLIC_RUM_SAMPLE_RATE is the cost lever, 0..1; anything unparseable or",
      "out of range falls back to 0.1 (one session in ten).",
    ],
    keys: [
      {
        key: "NEXT_PUBLIC_RUM_APP_MONITOR_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent:
          "no SDK is ever fetched and the page is unchanged -- the Core Web Vitals half needs none of this and keeps working on its own",
      },
      {
        key: "NEXT_PUBLIC_RUM_IDENTITY_POOL_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as NEXT_PUBLIC_RUM_APP_MONITOR_ID",
      },
      {
        key: "NEXT_PUBLIC_RUM_GUEST_ROLE_ARN",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as NEXT_PUBLIC_RUM_APP_MONITOR_ID",
      },
      {
        key: "NEXT_PUBLIC_RUM_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as NEXT_PUBLIC_RUM_APP_MONITOR_ID",
      },
      {
        key: "NEXT_PUBLIC_RUM_SAMPLE_RATE",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "one session in ten is recorded",
      },
    ],
  },
  {
    seam: "arcgis",
    doc: [
      "ArcGIS location services -- the maps' place names drawn as sharp vector text",
      "(src/lib/sites/basemap.ts). NEXT_PUBLIC_ because the browser sends it with every",
      "label request; restrict the key to DiveDay's domains in the ArcGIS dashboard.",
      "Vercel needs it in Production and Preview: a preview build inlines it too.",
    ],
    keys: [
      {
        key: "NEXT_PUBLIC_ARCGIS_API_KEY",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "the maps keep Esri's raster place labels, which blur on a retina screen",
      },
    ],
  },
  {
    seam: "vercel-cron",
    doc: [
      "Scheduled routes (ADR 20260721-scheduled-reminder-cadence). EventBridge Scheduler",
      "invokes the cron dispatcher Lambda (infra/lib/cron-dispatcher-handler.ts), which",
      "GETs each /api/cron/* route listed in config/crons.json with this as a bearer",
      "token. The stack mints it as its own Secrets Manager secret, diveday/cron-secret,",
      "which only that Lambda reads: the dispatcher never touches APP_SECRET_SEED, from",
      "which the session and credential-sealing keys derive.",
    ],
    keys: [
      {
        key: "CRON_SECRET",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent:
          "the endpoint is unavailable (503), so nothing can trigger reminder sends by accident",
      },
    ],
  },
  {
    seam: "provider-usage",
    doc: [
      "Provider usage guardrails (ADR 20260806-provider-usage-guardrails,",
      "docs/engineering/cost-guardrails-runbook.md). GET /api/cron/usage polls Vercel's",
      "and Neon's own usage APIs daily and emails ALERT_EMAIL when a ceiling in",
      "src/lib/platform/cost-guardrails.ts is approached. Alert-only: nothing is ever disabled",
      "or throttled. Prefixed USAGE_ rather than VERCEL_/NEON_ because VERCEL_ is the",
      "namespace Vercel injects its own system variables into.",
      "",
      "USAGE_VERCEL_TOKEN is a Vercel access token with billing read scope;",
      "USAGE_VERCEL_TEAM_ID is the team the charges are billed to (team_...).",
      "USAGE_NEON_API_KEY is a Neon API key; USAGE_NEON_ORG_ID is the org the",
      "consumption endpoint reports for (org-...). Each pair is all-or-nothing: a",
      "token without its id reads as not configured.",
    ],
    keys: [
      {
        key: "USAGE_VERCEL_TOKEN",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "the affected ceiling reports not_configured, which is deliberately *not* the same as ok anywhere it is shown",
      },
      {
        key: "USAGE_VERCEL_TEAM_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as USAGE_VERCEL_TOKEN",
      },
      {
        key: "USAGE_NEON_API_KEY",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as USAGE_VERCEL_TOKEN",
      },
      {
        key: "USAGE_NEON_ORG_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as USAGE_VERCEL_TOKEN",
      },
    ],
  },
  {
    seam: "platform-health",
    doc: [
      "The platform health page, /platform (ADR 20261223-platform-health-page). GET",
      "/api/cron/platform-health reads these services every Monday. Every credential here",
      "is read-only. A signal whose credential is missing shows red and says it is not",
      "connected; it never shows as fine.",
      "",
      "HEALTH_GITHUB_TOKEN is a fine-grained GitHub token for this repository alone, with",
      "read access to Actions, Issues and Dependabot alerts. HEALTH_SENTRY_TOKEN is a",
      "Sentry token with project:read and event:read. The HEALTH_AWS_* user reads CloudWatch",
      "alarm states and metrics, and nothing else.",
    ],
    keys: [
      {
        key: "HEALTH_GITHUB_TOKEN",
        from: "manual",
        targets: VERCEL,
        absent:
          "critical advisories show as not connected, and the workflow rows are read without a token under GitHub's low anonymous limit",
      },
      {
        key: "HEALTH_SENTRY_TOKEN",
        from: "manual",
        targets: VERCEL,
        absent: "the unresolved Sentry issues row shows as not connected",
      },
      {
        key: "HEALTH_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: VERCEL,
        absent: "the database dump and CloudWatch alarm rows show as not connected",
      },
      {
        key: "HEALTH_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: VERCEL,
        absent: "as HEALTH_AWS_ACCESS_KEY_ID",
      },
    ],
  },
  {
    seam: "claude",
    doc: [
      "Claude assists (ADR 20261018-claude-assists). Unset, every assist is dark and",
      "each feature works exactly as it does without Claude; DIVEDAY_DISABLE_EXTERNAL_HTTP=1",
      "darkens them too. The per-shop monthly cap is in USD (default 15); at the cap a",
      "shop's assists go dark until the first of the next UTC month. A demo shop's cap",
      "is 1, and every demo together goes dark at the shared demo allowance (10).",
    ],
    keys: [
      {
        key: "ANTHROPIC_API_KEY",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "every Claude assist is dark and the anthropic_spend ceiling reports not_configured",
      },
      {
        key: "DIVEDAY_CLAUDE_SHOP_MONTHLY_CAP_USD",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "each shop's Claude assists are capped at $15 a month",
      },
      {
        key: "DIVEDAY_CLAUDE_DEMO_SHOP_MONTHLY_CAP_USD",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "each demo shop's Claude assists are capped at $1 a month",
      },
      {
        key: "DIVEDAY_CLAUDE_DEMO_MONTHLY_CAP_USD",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "every demo shop together is capped at $10 a month",
      },
    ],
  },
  {
    seam: "s3-media",
    doc: [
      "Media object storage for course photos, recap memories, dive site maps, and",
      "shop logos (AWS-8, docs/architecture/aws-migration-dossier.md). Replaces Vercel",
      "Blob with an S3 bucket in the DiveDay AWS account. The diveday-media-uploader",
      "IAM user (infra/lib/infra-stack.ts S11b) holds scoped PutObject and DeleteObject",
      "permissions on the media bucket.",
      "",
      "Reads go through CloudFront, never the bucket: the bucket blocks all public",
      "access and grants GetObject only to that distribution, whose behaviours",
      "enumerate the seven public prefixes (arrival, courses, dive-sites, recap,",
      "shop-heroes, shop-logos, staff-profiles). The same bucket holds import-waivers/,",
      "import-receipts/ and medical-clearances/ -- medical and financial records and",
      "physicians' evaluations, read only server-side -- so nothing at the edge may",
      "reach them (issues #1013, #1252, #1352).",
    ],
    keys: [
      {
        key: "MEDIA_BUCKET_NAME",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "image uploads report not_configured and fall back to local dev stubs",
      },
      {
        key: "MEDIA_AWS_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as MEDIA_BUCKET_NAME",
      },
      {
        key: "MEDIA_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as MEDIA_BUCKET_NAME",
      },
      {
        key: "MEDIA_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as MEDIA_BUCKET_NAME",
      },
      {
        key: "MEDIA_PUBLIC_URL_BASE",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "falls back to the direct S3 bucket endpoint, which answers 403 to every viewer",
        // The CloudFront distribution's domain -- the alternate one from
        // cdk.json's mediaDomainName when set, otherwise the *.cloudfront.net
        // name AWS assigns. It is not decoration in either case: three
        // allowlists derive from this single value (the CSP img-src in
        // src/features/platform/content-security-policy.ts, the image-optimizer patterns in
        // next.config.ts, and isManagedStorageUrl in
        // src/lib/platform/blob-host.ts), and media URLs are stored absolute, so
        // changing it strands every row written before the change.
      },
    ],
  },
  {
    seam: "integrations",
    doc: [
      "Outbound integrations a shop connects for itself (src/features/shop-setup/integrations).",
      "Each is one DiveDay-owned app registration with the provider, shared by every",
      "shop: the per-shop half is an OAuth grant sealed into shop_integrations, never",
      "a variable. Zapier needs no registration at all -- a shop pastes its own hook",
      "URL -- so it has no key here. Absent, the provider's card on",
      "/shop/<slug>/settings/integrations says it is unavailable and refuses to start",
      "an authorization; nothing else in the app changes.",
    ],
    keys: [
      {
        key: "SHOPIFY_CLIENT_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "Shopify cannot be connected; the card reads not configured",
      },
      {
        key: "SHOPIFY_CLIENT_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as SHOPIFY_CLIENT_ID",
      },
      {
        key: "SHOPIFY_API_VERSION",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent:
          "uses the Admin API version pinned in src/features/shop-setup/integrations/shopify.ts",
      },
      {
        key: "SQUARE_CLIENT_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "Square cannot be connected; no Square API calls are made",
      },
      {
        key: "SQUARE_CLIENT_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as SQUARE_CLIENT_ID",
      },
      {
        key: "SQUARE_ENVIRONMENT",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "Square requires explicit sandbox or production; no default",
      },
      {
        key: "QUICKBOOKS_CLIENT_ID",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "QuickBooks cannot be connected; the card reads not configured",
      },
      {
        key: "QUICKBOOKS_CLIENT_SECRET",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "as QUICKBOOKS_CLIENT_ID",
      },
      {
        key: "QUICKBOOKS_ENVIRONMENT",
        from: "manual",
        targets: LOCAL_AND_VERCEL,
        absent: "defaults to sandbox, so nothing reaches a real company file",
      },
    ],
  },
  {
    seam: "s3-backup",
    doc: [
      "DiveDay's own scheduled logical export -- the platform recovery layer, not the",
      "per-shop one (ADR 20260812-platform-backup-runner,",
      "docs/engineering/backup-and-restore-runbook.md S2). GET /api/cron/platform-backup",
      "builds every non-demo shop's export bundle weekly and PUTs it to DiveDay's own",
      "private, versioned bucket. The credential is the diveday-backup-uploader IAM user",
      "(infra/lib/infra-stack.ts S11), which can PutObject and nothing else -- no read, no",
      "list, no delete -- so a leak cannot read a shop's exported waivers back out.",
      "",
      "All four or nothing: a half-configured uploader looks configured and silently",
      "stores nothing, which is the one failure a backup cannot afford.",
    ],
    keys: [
      {
        key: "PLATFORM_BACKUP_BUCKET",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent:
          "the weekly platform backup answers 501 and stores nothing; the shop-owned backups in S2b are unaffected",
      },
      {
        key: "PLATFORM_BACKUP_AWS_REGION",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as PLATFORM_BACKUP_BUCKET",
      },
      {
        key: "PLATFORM_BACKUP_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as PLATFORM_BACKUP_BUCKET",
      },
      {
        key: "PLATFORM_BACKUP_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL_AND_VERCEL,
        absent: "as PLATFORM_BACKUP_BUCKET",
      },
    ],
  },
  {
    seam: "reg-suit",
    doc: [
      "reg-suit visual regression testing via S3. The reg-suit-bot IAM user",
      "(infra/lib/infra-stack.ts S2). Locally these values are only for running",
      "`pnpm visual`; CI assumes the GitHub OIDC role instead of using static AWS",
      "credentials. The bucket name is also sent to GitHub Actions as a repository",
      "secret. Never sent to Vercel -- the application does not read them. The region is here because",
      "the bucket moved with the estate and two callers were still pointing at the",
      "old one, which reads as an empty baseline rather than an error.",
    ],
    keys: [
      {
        key: "REG_SUIT_AWS_REGION",
        from: "stack",
        targets: LOCAL,
        absent: "`pnpm visual` reaches for the baseline bucket in the wrong region",
      },
      {
        key: "REG_SUIT_S3_BUCKET_NAME",
        from: "stack",
        targets: LOCAL_AND_GITHUB,
        absent: "`pnpm visual` cannot compare against a baseline",
      },
      {
        key: "REG_SUIT_AWS_ACCESS_KEY_ID",
        from: "stack",
        targets: LOCAL,
        absent: "as REG_SUIT_S3_BUCKET_NAME",
      },
      {
        key: "REG_SUIT_AWS_SECRET_ACCESS_KEY",
        from: "stack",
        targets: LOCAL,
        absent: "as REG_SUIT_S3_BUCKET_NAME",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "CDK-generated root material for AUTH_SECRET, SECRET_ENCRYPTION_KEY, and",
      "CRON_SECRET. It is only an input to scripts/distribute-env.mjs: never put it in",
      "Vercel, GitHub, or another deployed environment.",
    ],
    keys: [
      {
        key: "APP_SECRET_SEED",
        from: "stack",
        targets: LOCAL,
        absent: "the three derived secrets fall back to their non-production defaults",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "The e2e harness's own switches, set by playwright.config.ts on every server it",
      "starts and never anywhere else. DIVEDAY_E2E=1 re-opens the /api/test/* routes in",
      "a production runtime; DIVEDAY_E2E_SECRET is the bearer token those routes also",
      "require (src/features/platform/e2e-test-routes/rules.ts). Both stay closed while DATABASE_URL is",
      "set, and `pnpm check:repo env` fails a production build that carries either one.",
    ],
    keys: [
      {
        key: "DIVEDAY_E2E",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "the /api/test/* routes are closed in a production runtime",
      },
      {
        key: "DIVEDAY_E2E_DB_SNAPSHOT",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "each e2e server migrates and seeds its own in-memory database",
      },
      {
        key: "DIVEDAY_TEST_DURATIONS_OUT",
        from: "harness",
        targets: NOWHERE,
        absent: "duration reporter emits no artifact or measurement summary",
      },
      {
        key: "DIVEDAY_TEMPLATE_CACHE_HIT",
        from: "harness",
        targets: NOWHERE,
        absent:
          "records the fixture cache restore result in CI measurements; absent means no reported hit",
      },
      {
        key: "DIVEDAY_IMAGE_SMOKE",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent:
          "the normal E2E build keeps image optimization disabled for deterministic screenshots",
      },
      {
        key: "DIVEDAY_E2E_SECRET",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "every /api/test/* route refuses, whatever else is set",
      },
      {
        key: "DIVEDAY_CLOCK",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent:
          "the clock is the real one; src/lib/time/clock.ts refuses a frozen clock in production",
      },
      {
        key: "DIVEDAY_DISABLE_EXTERNAL_HTTP",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "outbound calls to providers are made",
      },
      {
        key: "DIVEDAY_RATE_LIMIT_DISABLED",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "the rate limiter runs",
      },
      {
        key: "DIVEDAY_OFFLINE_ROLL_CALL_WITNESS",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "the isolated test harness uses its ordinary fixture behavior",
      },
      {
        key: "DIVEDAY_TEST_CACHE_DIR",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "the unit tests keep their database template in the default cache directory",
      },
      {
        key: "DIVEDAY_TEST_POSTGRES_URL",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "the real-Postgres unit tests (`*.postgres.test.ts`) skip",
      },
      {
        key: "DIVEDAY_PRINT_QUERY_COUNTS",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "the render-cost tests stay quiet",
      },
      {
        key: "FC_SEED",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "each property test (src/test/property.ts) draws a fresh seed",
      },
      {
        key: "FC_RUNS",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "each property test runs its own default number of cases",
      },
      {
        key: "PGLITE_DATA_DIR",
        from: "harness",
        targets: NOWHERE,
        forbiddenInProduction: true,
        absent: "a local run keeps its embedded database in the default directory",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "DiveDay's public origin. Compiled into src/lib/messages/notifications/app-url.ts; the variable is",
      "an override for a fork or a self-hosted instance.",
    ],
    keys: [
      {
        key: "APP_HOST",
        from: "override",
        targets: NOWHERE,
        absent:
          "absent or blank, links and redirects use the origin compiled into src/lib/messages/notifications/app-url.ts",
      },
    ],
  },
  {
    seam: "sentry",
    doc: [
      "Sentry error reporting and cron monitors. The DSN is compiled in;",
      "`pnpm e2e:build` sets it empty to switch reporting off. Each cron monitor slug",
      "defaults to `diveday-<id>` and Sentry upserts the monitor on its first",
      "check-in; a variable renames it for a fork's own Sentry project.",
    ],
    keys: [
      {
        key: "NEXT_PUBLIC_SENTRY_DSN",
        from: "override",
        targets: NOWHERE,
        absent: "errors report to the DSN compiled into the code; empty switches reporting off",
      },
      {
        key: "SENTRY_CRON_MONITORS",
        from: "override",
        targets: NOWHERE,
        absent:
          "every cron route checks in to its monitor; set it to a comma-separated list of slugs (Sentry's free plan allows one, so `diveday-shop-tick`) and the rest skip the check-in",
      },
      {
        key: "SENTRY_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_BACKUP_EXPORT_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_DAILY_SWEEPS_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_DEMO_REFRESH_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_DIETARY_RETENTION_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_FOUNDER_METRICS_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_INTEGRATIONS_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_PLATFORM_BACKUP_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_PLATFORM_HEALTH_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_PRICING_VOLUME_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_RECAP_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_RETENTION_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_SHOP_TICK_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_TRIP_SERIES_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_USAGE_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_WAIVER_SEALS_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
      {
        key: "SENTRY_WALLET_PASSES_CRON_MONITOR_SLUG",
        from: "override",
        targets: NOWHERE,
        absent: "the cron route checks in under its compiled-in `diveday-<id>` monitor",
      },
    ],
  },
  {
    seam: null,
    doc: [
      "Set by the platform the code runs on: Node, Next, Vercel, GitHub Actions or",
      "the test setup. Nobody supplies these, and .env.example leaves them out.",
    ],
    keys: [
      {
        key: "NODE_ENV",
        from: "platform",
        targets: NOWHERE,
        absent: "set by Node and Next",
      },
      {
        key: "NEXT_RUNTIME",
        from: "platform",
        targets: NOWHERE,
        absent: "set by Next per runtime",
      },
      {
        key: "PORT",
        from: "platform",
        targets: NOWHERE,
        absent: "set by Next to the bound server port; isolates loopback e2e auth transport",
      },
      {
        key: "DEPLOY_ENV",
        from: "platform",
        targets: NOWHERE,
        absent: "set by the AWS deploy; Vercel sets VERCEL_ENV instead",
      },
      {
        key: "DEPLOY_COMMIT",
        from: "platform",
        targets: NOWHERE,
        absent: "set by the AWS deploy; Vercel sets VERCEL_GIT_COMMIT_SHA instead",
      },
      {
        key: "VERCEL_ENV",
        from: "platform",
        targets: NOWHERE,
        absent: "set by Vercel",
      },
      {
        key: "VERCEL_GIT_COMMIT_SHA",
        from: "platform",
        targets: NOWHERE,
        absent: "set by Vercel",
      },
      {
        key: "ImageOS",
        from: "platform",
        targets: NOWHERE,
        absent:
          "GitHub hosted runner image identity is unavailable; duration observations use local or self-hosted strata",
      },
      {
        key: "CI",
        from: "platform",
        targets: NOWHERE,
        absent: "marks hosted or self-hosted CI duration observations; absent means local weights",
      },
      {
        key: "GITHUB_SHA",
        from: "platform",
        targets: NOWHERE,
        absent: "identifies the source commit of a duration artifact; absent is labeled local",
      },
      {
        key: "GITHUB_RUN_ID",
        from: "platform",
        targets: NOWHERE,
        absent: "identifies a complete CI duration run; absent observations are not calibrated",
      },
      {
        key: "GITHUB_STEP_SUMMARY",
        from: "platform",
        targets: NOWHERE,
        absent: "receives measurement summaries in GitHub Actions; absent prints console only",
      },
      {
        key: "GITHUB_ACTIONS",
        from: "platform",
        targets: NOWHERE,
        absent: "set by GitHub Actions; the failed-file annotations switch on under it",
      },
      {
        key: "TZ",
        from: "platform",
        targets: NOWHERE,
        absent: "the test setup pins the process zone",
      },
      {
        key: "NEXT_PUBLIC_DIVEDAY_BUILD_ID",
        from: "platform",
        targets: NOWHERE,
        absent: "set by next.config.ts from the build id; names the build in every document",
      },
    ],
  },
]);

/** @typedef {(typeof ENV_GROUPS)[number]["keys"][number]} EnvEntry */

/** Every entry, flattened, in `.env.example` order. */
export const ENV_ENTRIES = ENV_GROUPS.flatMap(
  /** @returns {readonly EnvEntry[]} */
  (group) => group.keys,
);

/** Every key name, in `.env.example` order. */
export const ENV_KEYS = ENV_ENTRIES.map((entry) => entry.key);

/** Keys that appear in more than one row. Empty in a valid registry. */
export const duplicateKeys = (keys = ENV_KEYS) => [
  ...new Set(keys.filter((key, index) => keys.indexOf(key) !== index)),
];

// Refused at import, because every generated file inherits a duplicate row: two
// `KEY=` lines in `.env.example`, `.env.manual` and `.env.vercel`, and the
// Vercel upload refuses the last of those (scripts/import-vercel-env.mjs).
const duplicated = duplicateKeys();
if (duplicated.length > 0) {
  throw new Error(
    `config/env-registry.mjs registers ${duplicated.join(", ")} more than once. Keep one row per key.`,
  );
}

// Refused at import for the same reason: a group that does not say which seam it
// configures, or says it in another shape, is a vendor nobody can find from here.
const unseamed = ENV_GROUPS.filter(
  (group) =>
    !("seam" in group) || (group.seam !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(group.seam)),
);
if (unseamed.length > 0) {
  throw new Error(
    `config/env-registry.mjs has a group with no kebab-case \`seam\` (or null): ${unseamed.map((group) => group.keys[0]?.key).join(", ")}.`,
  );
}

const byKey = new Map(ENV_ENTRIES.map((entry) => [entry.key, entry]));

/** The registry row for a key, or undefined for one this app does not read. */
export const envEntry = (key) => byKey.get(key);

/** Keys with a given provenance, in file order. */
export const keysFrom = (...from) =>
  ENV_ENTRIES.filter((entry) => from.includes(entry.from)).map((entry) => entry.key);

/**
 * Whether a human is the only possible source. These are exactly the lines
 * `.env.manual` carries, and the only ones anybody is ever asked to fill in.
 */
export const isManual = (key) => byKey.get(key)?.from === "manual";

/**
 * Whether the deployed stack decides this value, directly or through the seed.
 * There is no local override for these: `.env.manual` holding one is an error,
 * not a preference.
 */
export const isStackProduced = (key) => {
  const from = byKey.get(key)?.from;
  return from === "stack" || from === "derived";
};

/** Keys a production deployment must carry; see `requiredInProduction` above. */
export const keysRequiredInProduction = () =>
  ENV_ENTRIES.filter((entry) => entry.requiredInProduction === true).map((entry) => entry.key);

/** Keys a production deployment must not carry; see `forbiddenInProduction` above. */
export const keysForbiddenInProduction = () =>
  ENV_ENTRIES.filter((entry) => entry.forbiddenInProduction === true).map((entry) => entry.key);

/** Whether a target file carries this key at all. */
export const goesTo = (key, target) => Boolean(byKey.get(key)?.targets.includes(target));

/**
 * Whether `.env.manual` may speak for this key.
 *
 * Exactly what a human is the source of. What may never be overridden is a
 * credential the stack mints, which is a different question and has its own
 * answer above.
 *
 * This is `isManual` today, and kept as its own name because it answers a
 * different question: `isManual` is "who fills this in", this is "may
 * `.env.manual` hold it at all". They agreed for one reason -- the only
 * non-manual overridable rows were the checked-in constants, and those are
 * gone (see the provenance note at the top). Collapsing the two would bake
 * that coincidence into the shape of the file.
 */
export const isOverridable = (key) => isManual(key);
