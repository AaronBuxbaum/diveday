import { and, eq, isNull, lte, ne, type SQL } from "drizzle-orm";
import { cache } from "react";
import type { DbExecutor } from "@/db/client";
import { DEMO_SHOP_SLUG } from "@/db/demo/demo-shop";
import type { ShopStripeAccount } from "@/db/schema";
import { shopStripeAccounts, shops } from "@/db/schema";
import { type ShopCurrency, toShopCurrency } from "@/lib/money/money";
import type { AccountStatusResult } from "@/lib/money/payments/connect";
import {
  type InvoiceCustomerAddress,
  isUsableInvoiceCustomerAddress,
} from "@/lib/money/payments/invoicing";
import {
  type DemoStripeAccount,
  demoStripeAccount,
  isDemoTestModeAccount,
  mayOfferPayment,
  type StripeAccountHolder,
} from "@/lib/money/payments/stripe-keys";
import { type ChargeTax, chargeTax } from "@/lib/money/tax";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/**
 * The currency this shop charges and displays in — `shops.currency`, the
 * single source of truth (docs ADR 20260731-shop-currency). Every payments
 * path that is about to write a *new* row or call Stripe reads it from here
 * rather than from the connected account, so one shop setting decides what a
 * diver is asked for.
 *
 * Narrowed through `toShopCurrency`, so a row holding something we no longer
 * support reads as the default instead of reaching `Intl` (or Stripe) as
 * garbage. A missing shop reads as the default too: every caller has already
 * resolved the shop by the time it gets here, and a currency lookup is not
 * where a tenant check belongs.
 */
export async function getShopCurrency(db: DbExecutor, shopId: string): Promise<ShopCurrency> {
  const [row] = await db
    .select({ currency: shops.currency })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return toShopCurrency(row?.currency);
}

/** What new Stripe Checkout sessions and invoices say about tax. */
export async function getShopTax(db: DbExecutor, shopId: string): Promise<ChargeTax> {
  const [row] = await db
    .select({
      taxEnabled: shops.taxEnabled,
      pricesIncludeTax: shops.pricesIncludeTax,
      addressCountry: shops.addressCountry,
      currency: shops.currency,
    })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return row ? chargeTax(row) : { taxEnabled: false, taxInclusive: false };
}

/**
 * **The billing address a demo shop bills itself at, or null.**
 *
 * Stripe Tax cannot calculate without a customer location, so turning the
 * opt-in on makes one mandatory on every invoice. That is right for a real
 * shop — the location decides the jurisdiction, and guessing it would compute
 * somebody else's tax and present it as fact.
 *
 * The canonical demo is the one shop where there is nobody to ask. It has tax
 * on so its report has something to report and its settings row shows the
 * feature at all (src/db/seed/index.ts), and the invoices it raises are counter sales
 * whose location genuinely *is* the shop. So it falls back to its own address
 * rather than refusing, and `orders?add=1` prefills the same fields for the same
 * reason.
 *
 * `is_demo` is the whole gate. A real shop with tax on and no address supplied
 * is still refused with `tax_location_required`, which is what
 * `createOrder`'s caller renders as a field error.
 */
export async function demoShopBillingAddress(
  db: DbExecutor,
  shopId: string,
): Promise<InvoiceCustomerAddress | null> {
  const [row] = await db
    .select({
      isDemo: shops.isDemo,
      line1: shops.addressStreet,
      city: shops.addressLocality,
      state: shops.addressRegion,
      postalCode: shops.addressPostalCode,
      country: shops.addressCountry,
    })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!row?.isDemo) return null;
  const address = {
    line1: row.line1 ?? "",
    city: row.city ?? "",
    state: row.state ?? undefined,
    postalCode: row.postalCode ?? "",
    country: row.country ?? "",
  };
  return isUsableInvoiceCustomerAddress(address) ? address : null;
}

/**
 * The two currency codes when the shop's declared currency and the one Stripe
 * reports for its connected account disagree, or null when they don't.
 *
 * `shop_stripe_accounts.default_currency` is advisory: it is what Stripe
 * *reports*, and it never silently overrides what the shop chose. But a
 * mismatch is worth saying out loud, because Stripe will refuse (or settle
 * with an FX conversion the shop didn't ask for) a charge in a currency the
 * connected account can't take. Returns codes, never a sentence — the settings
 * page picks the words (docs ADR 20260731-domain-layer-copy-leaks).
 *
 * Null for a shop with no connected account, or one whose account has not
 * reported a currency yet: there is nothing to disagree with, and warning
 * about it would be noise on a shop that simply hasn't connected Stripe.
 */
export type StripeCurrencyMismatch = {
  /** What the shop declared in settings — what DiveDay will actually charge in. */
  shopCurrency: ShopCurrency;
  /** What Stripe reports the connected account settles in, lowercase. */
  accountCurrency: string;
};

export function stripeCurrencyMismatch(
  shopCurrency: string,
  account: ShopStripeAccount | null,
): StripeCurrencyMismatch | null {
  if (!account || account.disconnectedAt !== null) return null;
  const accountCurrency = account.defaultCurrency?.trim().toLowerCase();
  if (!accountCurrency) return null;
  const declared = toShopCurrency(shopCurrency);
  return accountCurrency === declared ? null : { shopCurrency: declared, accountCurrency };
}

/**
 * A shop's connected account, or null when it has none **or may not offer
 * payment through it**: a demo shop whose account could only be called with the
 * live platform key reads as unconnected everywhere, so `canAcceptPayments` is
 * false for it on every surface (ADR 20261009-demo-test-mode-payments,
 * `mayOfferPayment`).
 */
export async function getShopStripeAccount(
  db: DbExecutor,
  shopId: string,
): Promise<ShopStripeAccount | null> {
  return payableRow(db, eq(shopStripeAccounts.shopId, shopId));
}

/**
 * {@link getShopStripeAccount}, read once per render. The shop home reads the account for its setup
 * ledger and payments
 * row, and Today's queue reads it again for the payment rows' invoice controls;
 * inside one render the two are one statement.
 *
 * Keyed on the executor as well as the shop, so a transaction handle never
 * shares a row with the pool (`cache()` keys on argument identity), and only
 * for a render: in an action, a route handler or a test `cache()` calls
 * straight through. Money-moving code keeps the uncached reader — a checkout
 * or a webhook must see the row as it is now.
 */
export const shopStripeAccountForRender = cache(
  (db: DbExecutor, shopId: string): Promise<ShopStripeAccount | null> =>
    getShopStripeAccount(db, shopId),
);

// no-shop-ok: a provider callback; the provider's own id finds the shop
export async function getShopStripeAccountByAccountId(
  db: DbExecutor,
  stripeAccountId: string,
): Promise<ShopStripeAccount | null> {
  return payableRow(db, eq(shopStripeAccounts.stripeAccountId, stripeAccountId));
}

async function payableRow(db: DbExecutor, where: SQL): Promise<ShopStripeAccount | null> {
  const [row] = await db
    .select({ account: shopStripeAccounts, isDemo: shops.isDemo, slug: shops.slug })
    .from(shopStripeAccounts)
    .innerJoin(shops, eq(shops.id, shopStripeAccounts.shopId))
    .where(where)
    .limit(1);
  if (!row) return null;
  return mayOfferPayment(row.account.stripeAccountId, holderOf(row)) ? row.account : null;
}

function holderOf(shop: { isDemo: boolean; slug: string }): NonNullable<StripeAccountHolder> {
  return { isDemo: shop.isDemo, isCanonicalDemo: shop.isDemo && shop.slug === DEMO_SHOP_SLUG };
}

/** Who holds a connected account (`stripeSecretKeyFor`), or null when no shop does. */
// no-shop-ok: a provider callback; the provider's own id finds the shop
export async function stripeAccountHolder(
  db: DbExecutor,
  stripeAccountId: string,
): Promise<StripeAccountHolder> {
  const [row] = await db
    .select({ isDemo: shops.isDemo, slug: shops.slug })
    .from(shopStripeAccounts)
    .innerJoin(shops, eq(shops.id, shopStripeAccounts.shopId))
    .where(eq(shopStripeAccounts.stripeAccountId, stripeAccountId))
    .limit(1);
  return row ? holderOf(row) : null;
}

/** One row per shop: a reconnect after a disconnect replaces the prior account id. */
export async function upsertShopStripeAccount(
  db: DbExecutor,
  shopId: string,
  stripeAccountId: string,
): Promise<ShopStripeAccount> {
  const values = {
    shopId,
    stripeAccountId,
    connectedAt: nowDate(),
    disconnectedAt: null,
    paymentsRestrictedAt: null,
    updatedAt: nowDate(),
  };
  const [row] = await db
    .insert(shopStripeAccounts)
    .values(values)
    .onConflictDoUpdate({ target: shopStripeAccounts.shopId, set: values })
    .returning();
  if (!row) throw new Error("upsertShopStripeAccount: insert returned no row");
  return row;
}

export type StripeAccountStatusFlags = {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  /** Omit to leave the stored currency untouched (e.g. a caller that hasn't read it from Stripe). */
  defaultCurrency?: string;
};

// no-shop-ok: a provider callback; the provider's own id finds the shop
export async function setShopStripeAccountStatus(
  db: DbExecutor,
  stripeAccountId: string,
  status: StripeAccountStatusFlags,
): Promise<ShopStripeAccount | null> {
  return (await applyStripeAccountStatus(db, stripeAccountId, status)).account;
}

/**
 * Store Stripe's flags for an account, and say whether this write is the one
 * that turned card payments **off** on an account that had them on:
 * `account.updated` with `charges_enabled` false means Stripe has
 * restricted the account, and the owner has to hear it from somebody.
 *
 * The claim is one conditional update — it matches only a connected row whose
 * payments were on — so a redelivered event, or two deliveries racing, find
 * nothing to claim and the owner's email goes once per change of state. An
 * account that never had payments on (still onboarding) is not restricted;
 * that is Settings' story. Turning payments back on clears the mark, so the
 * next restriction is news again.
 */
// no-shop-ok: a provider callback; the provider's own id finds the shop
export async function applyStripeAccountStatus(
  db: DbExecutor,
  stripeAccountId: string,
  status: StripeAccountStatusFlags,
): Promise<{ account: ShopStripeAccount | null; newlyRestricted: boolean }> {
  const { defaultCurrency, ...flags } = status;
  const now = nowDate();
  return db.transaction(async (tx) => {
    const claimed = flags.chargesEnabled
      ? []
      : await tx
          .update(shopStripeAccounts)
          .set({ paymentsRestrictedAt: now })
          .where(
            and(
              eq(shopStripeAccounts.stripeAccountId, stripeAccountId),
              eq(shopStripeAccounts.chargesEnabled, true),
              isNull(shopStripeAccounts.disconnectedAt),
            ),
          )
          .returning({ shopId: shopStripeAccounts.shopId });
    const [row] = await tx
      .update(shopStripeAccounts)
      .set({
        ...flags,
        ...(defaultCurrency ? { defaultCurrency } : {}),
        ...(flags.chargesEnabled ? { paymentsRestrictedAt: null } : {}),
        updatedAt: now,
      })
      .where(eq(shopStripeAccounts.stripeAccountId, stripeAccountId))
      .returning();
    return { account: row ?? null, newlyRestricted: claimed.length > 0 };
  });
}

/**
 * Mark a connected account disconnected.
 *
 * Repeat-safe on an already-disconnected row: the update only matches a row
 * whose `disconnected_at` is null, so a re-run leaves the original timestamp
 * exactly where it was instead of walking it forward. The already-disconnected
 * row is still returned, so callers cannot tell a first disconnect from a
 * repeat and do not need to.
 *
 * That guard alone does **not** protect a legitimate reconnect, and it is
 * important not to believe it does: `upsertShopStripeAccount` sets
 * `disconnected_at = null`, which is exactly the state the guard permits. A
 * redelivered `account.application.deauthorized` — which Stripe will retry for
 * ~3 days, and which the route now re-reaches after a failed handle releases
 * its claim (PAY-M1) — would re-disconnect a shop that has since reconnected
 * and force `charges_enabled` false on a live account.
 *
 * `deauthorizedAt` is what closes that: pass the event's own Stripe `created`
 * time and the update additionally requires the account to have been connected
 * *before* the deauthorization happened. A reconnect moves `connected_at`
 * forward, so a stale redelivery finds nothing to disconnect — the same
 * "compare Stripe's own clock, not ours" discipline `hasNewerAccountUpdate`
 * uses for `account.updated`. Omit it for a disconnect a human is performing
 * right now (the settings page), where there is no stale event to order
 * against.
 */
// no-shop-ok: a provider callback; the provider's own id finds the shop
export async function disconnectShopStripeAccount(
  db: DbExecutor,
  stripeAccountId: string,
  options: { deauthorizedAt?: Date } = {},
): Promise<ShopStripeAccount | null> {
  const [row] = await db
    .update(shopStripeAccounts)
    .set({
      disconnectedAt: nowDate(),
      chargesEnabled: false,
      payoutsEnabled: false,
      // Disconnected is its own state, and a reason of its own for no
      // payments; the restriction belonged to the connection that ended.
      paymentsRestrictedAt: null,
      updatedAt: nowDate(),
    })
    .where(
      and(
        eq(shopStripeAccounts.stripeAccountId, stripeAccountId),
        isNull(shopStripeAccounts.disconnectedAt),
        ...(options.deauthorizedAt
          ? [lte(shopStripeAccounts.connectedAt, options.deauthorizedAt)]
          : []),
      ),
    )
    .returning();
  if (row) return row;
  // Either already disconnected (nothing to do, and nothing to move) or no
  // such account at all — the lookup tells the two apart for the caller.
  return getShopStripeAccountByAccountId(db, stripeAccountId);
}

/**
 * When Stripe turned this shop's card payments off, while they are still off
 * on a connected account; null otherwise. Today's owner row
 * reads it off the account the render already holds
 * (`shopStripeAccountForRender`), never with a statement of its own.
 */
export function paymentsRestrictedSince(account: ShopStripeAccount | null): Date | null {
  if (!account || account.disconnectedAt !== null || account.chargesEnabled) return null;
  return account.paymentsRestrictedAt;
}

/**
 * Fail-closed readiness for creating an order: connected, not since
 * disconnected, and Stripe reports charges as currently enabled.
 */
export function canAcceptPayments(account: ShopStripeAccount | null): boolean {
  return !!account && account.disconnectedAt === null && account.chargesEnabled;
}

/**
 * Which checkout a booking on `account` hands off to, once it can take a
 * charge at all: Stripe, or Stripe in test mode, which only the canonical
 * demo's account ever is (ADR 20261009-demo-test-mode-payments).
 */
export function checkoutMode(account: ShopStripeAccount | null): true | "test-mode" {
  return isDemoTestModeAccount(account?.stripeAccountId) ? "test-mode" : true;
}

/** Refresh stored account flags from a live Stripe lookup; a failed lookup leaves the stored row untouched. */
// no-shop-ok: a provider callback; the provider's own id finds the shop
export async function refreshShopStripeAccountStatus(
  db: DbExecutor,
  stripeAccountId: string,
  result: AccountStatusResult,
): Promise<ShopStripeAccount | null> {
  if (result.status !== "ok") return getShopStripeAccountByAccountId(db, stripeAccountId);
  return setShopStripeAccountStatus(db, stripeAccountId, {
    chargesEnabled: result.account.chargesEnabled,
    payoutsEnabled: result.account.payoutsEnabled,
    detailsSubmitted: result.account.detailsSubmitted,
    defaultCurrency: result.account.defaultCurrency,
  });
}

/**
 * **Connect the canonical demo shop to its Stripe test-mode account, or take
 * the connection away** (ADR 20261009-demo-test-mode-payments).
 *
 * The connection is configuration, not something anybody does in the demo's
 * settings: `STRIPE_DEMO_ACCOUNT_ID` and `STRIPE_DEMO_SECRET_KEY`, both valid
 * ({@link demoStripeAccount}), write a row marked connected with charges on, so
 * the demo's public trip pages offer the same pay-at-booking step a connected
 * shop's do. Without them the demo has no row, and books without payment as it
 * always has.
 *
 * Only ever the canonical demo: matched on `is_demo` as well as the slug, the
 * same guard the nightly refresh makes, so a real shop can never be handed the
 * account. A minted demo cannot hold it either (one account, one shop: the
 * unique index on `stripe_account_id`). And if some other shop already holds
 * that account id, nothing is written and the mismatch is logged, rather than
 * taking an account away from a shop.
 *
 * Idempotent. Run by the seed, by every demo reset (which clears the row with
 * the rest of the shop's settings) and by the nightly demo refresh, so
 * configuring the pair on a deployment connects the demo by the next morning.
 */
export async function syncDemoStripeAccount(
  db: DbExecutor,
  shopId: string,
  config: DemoStripeAccount | null = demoStripeAccount(),
): Promise<"connected" | "cleared" | "skipped"> {
  const [shop] = await db
    .select({ isDemo: shops.isDemo, slug: shops.slug, currency: shops.currency })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop?.isDemo || shop.slug !== DEMO_SHOP_SLUG) return "skipped";

  if (!config) {
    await db.delete(shopStripeAccounts).where(eq(shopStripeAccounts.shopId, shopId));
    return "cleared";
  }

  const [elsewhere] = await db
    .select({ shopId: shopStripeAccounts.shopId })
    .from(shopStripeAccounts)
    .where(
      and(
        eq(shopStripeAccounts.stripeAccountId, config.accountId),
        ne(shopStripeAccounts.shopId, shopId),
      ),
    )
    .limit(1);
  if (elsewhere) {
    log("demo_stripe_account.held_elsewhere", "error", { shopId: elsewhere.shopId });
    return "skipped";
  }

  const values = {
    shopId,
    stripeAccountId: config.accountId,
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
    defaultCurrency: toShopCurrency(shop.currency),
    connectedAt: nowDate(),
    disconnectedAt: null,
    updatedAt: nowDate(),
  };
  await db
    .insert(shopStripeAccounts)
    .values(values)
    .onConflictDoUpdate({ target: shopStripeAccounts.shopId, set: values });
  return "connected";
}
