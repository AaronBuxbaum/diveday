import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shopSubscriptions, shops } from "@/db/schema";
import { reseedShopMoneyInCurrency } from "@/db/shop-setup/shops.test-support";
import {
  applyBillingEffect,
  getShopSubscription,
  recordShopCheckoutSession,
} from "@/features/money/shop-subscriptions";
import { fileScopedShopContext } from "@/test/db";
import {
  demoteOwnerToManager,
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const fileCtx = fileScopedShopContext();

/**
 * The two doors out to Stripe, run for real against a seeded database with the session, Next's
 * `redirect`, and Stripe's HTTP faked.
 */

import { signInAsPerson } from "@/test/harness";
import { openBillingPortalAction, startBillingCheckoutAction } from "./actions";

const fetchMock = vi.fn<typeof fetch>();

function stripeAnswers(body: unknown) {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
}

async function context({ demo = false } = {}) {
  const { db, shop } = fileCtx;
  if (!demo) await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const signIn = (personId: string) =>
    // The JWT claims owner every time: the gate must read the database instead.
    signInAsPerson(personId, { claims: { roles: ["owner"] } });
  return { db, shop, owner, captain, signIn };
}

function configure() {
  vi.stubEnv("BILLING_STRIPE_SECRET_KEY", "sk_test_billing");
  vi.stubEnv("BILLING_STRIPE_WEBHOOK_SECRET", "whsec_billing");
  vi.stubEnv("BILLING_STRIPE_PRICE_ID", "price_monthly");
  vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_ID", "price_metered");
  vi.stubEnv("BILLING_STRIPE_PERCENT_METER_EVENT", "diveday_percent_fee");
  vi.stubEnv("APP_HOST", "https://dive.day");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the owner gate", () => {
  it("refuses a captain whose session claims owner, before Stripe hears anything", async () => {
    const { captain, signIn } = await context();
    configure();
    await signIn(captain);
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis?notice=billing-not-authorized",
    );
    expect(await redirectedTo(() => openBillingPortalAction(new FormData()))).toBe(
      "/shop/blue-mantis?notice=billing-not-authorized",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a manager: billing is the owner's alone", async () => {
    const { db, owner, signIn } = await context();
    configure();
    await demoteOwnerToManager(db, owner);
    await signIn(owner);
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis?notice=billing-not-authorized",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("before Stripe is asked", () => {
  it("says billing is not turned on when the three values are absent", async () => {
    const { owner, signIn } = await context();
    await signIn(owner);
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=not-configured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never bills a demo shop", async () => {
    const { owner, signIn } = await context({ demo: true });
    configure();
    await signIn(owner);
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=demo",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Add a card", () => {
  it("mints the shop's customer, records it, and opens Checkout with nothing deferred", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    await signIn(owner);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "cus_new" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/c/1" }), {
          status: 200,
        }),
      );
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "https://checkout.stripe.com/c/1",
    );
    expect(await getShopSubscription(db, shop.id)).toMatchObject({
      stripeCustomerId: "cus_new",
      stripeCheckoutSessionId: "cs_1",
    });
    const checkoutBody = new URLSearchParams(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(checkoutBody.get("client_reference_id")).toBe(shop.id);
    expect(checkoutBody.get("customer")).toBe("cus_new");
    // No trial: without a granted free term the first charge is not deferred.
    expect(checkoutBody.has("subscription_data[trial_end]")).toBe(false);
    expect(checkoutBody.get("success_url")).toBe(
      "https://dive.day/shop/blue-mantis/settings/billing?notice=card-added",
    );
    // The default percentage offer uses only the meter and snapshots its terms.
    expect(checkoutBody.get("line_items[0][price]")).toBe("price_metered");
    expect(checkoutBody.has("line_items[0][quantity]")).toBe(false);
    expect(checkoutBody.has("line_items[1][price]")).toBe(false);
    expect(await getShopSubscription(db, shop.id)).toMatchObject({
      pricingPlan: "percent_of_volume",
      planMonthlyCents: 0,
      planBasisPoints: 100,
    });
  });

  it("sells a euro shop's percent plan in euros, on the euro metered price", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_IDS", "eur:price_metered_eur");
    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    await signIn(owner);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "cus_eur" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "cs_eur", url: "https://checkout.stripe.com/c/eur" }), {
          status: 200,
        }),
      );
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "https://checkout.stripe.com/c/eur",
    );
    const checkoutBody = new URLSearchParams(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(checkoutBody.get("currency")).toBe("eur");
    expect(checkoutBody.get("line_items[0][price]")).toBe("price_metered_eur");
    expect(checkoutBody.has("line_items[1][price]")).toBe(false);
  });

  it.each([
    { currency: "eur", amount: "2700" },
    { currency: "jpy", amount: "4700" },
  ] as const)(
    "sells a $currency shop its base fee in $currency beside the metered price",
    async ({ currency, amount }) => {
      const { db, shop, owner, signIn } = await context();
      configure();
      vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_IDS", `${currency}:price_metered_own`);
      vi.stubEnv("PRICING_MONTHLY_CENTS", "2900");
      vi.stubEnv("PRICING_BASIS_POINTS", "100");
      await reseedShopMoneyInCurrency(db, shop.id, currency);
      await signIn(owner);
      stripeAnswers({
        id: "cs_1",
        product: "prod_diveday",
        url: "https://checkout.stripe.com/c/1",
      });
      expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
        "https://checkout.stripe.com/c/1",
      );
      const checkout = fetchMock.mock.calls.find(([url]) =>
        String(url).endsWith("checkout/sessions"),
      );
      const checkoutBody = new URLSearchParams(String(checkout?.[1]?.body));
      expect(checkoutBody.get("currency")).toBe(currency);
      expect(checkoutBody.get("line_items[0][price_data][unit_amount]")).toBe(amount);
      expect(checkoutBody.get("line_items[1][price]")).toBe("price_metered_own");
    },
  );

  it("never sells a yen shop the dollar price while no yen price is configured", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_IDS", "eur:price_metered_eur");
    await reseedShopMoneyInCurrency(db, shop.id, "jpy");
    await signIn(owner);
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=not-configured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses the percent plan while its metered price is not configured", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_ID", "");
    vi.stubEnv("BILLING_STRIPE_PERCENT_METER_EVENT", "");
    vi.stubEnv("PRICING_BASIS_POINTS", "300");
    await signIn(owner);
    await db.insert(shopSubscriptions).values({
      shopId: shop.id,
      pricingPlan: "percent_of_volume",
      pricingPlanSource: "assigned",
    });
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=not-configured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sells the percent plan on its metered price and snapshots its rate", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    vi.stubEnv("PRICING_BASIS_POINTS", "300");
    vi.stubEnv("PRICING_BASIS_POINTS", "250");
    vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_ID", "price_metered");
    vi.stubEnv("BILLING_STRIPE_PERCENT_METER_EVENT", "diveday_fee_cents");
    await signIn(owner);
    await db.insert(shopSubscriptions).values({
      shopId: shop.id,
      pricingPlan: "percent_of_volume",
      pricingPlanSource: "assigned",
    });
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "cus_new" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.com/c/1" }), {
          status: 200,
        }),
      );
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "https://checkout.stripe.com/c/1",
    );
    const checkoutBody = new URLSearchParams(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(checkoutBody.get("line_items[0][price]")).toBe("price_metered");
    expect(checkoutBody.has("line_items[0][quantity]")).toBe(false);
    expect(checkoutBody.has("line_items[1][price]")).toBe(false);
    expect(await getShopSubscription(db, shop.id)).toMatchObject({
      pricingPlan: "percent_of_volume",
      pricingPlanSource: "assigned",
      planMonthlyCents: 0,
      planBasisPoints: 250,
    });
  });

  it("says Stripe did not answer, rather than throwing, when the customer call fails", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    await signIn(owner);
    fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=unavailable",
    );
    expect(await getShopSubscription(db, shop.id)).toBeNull();
  });

  it("sends a shop that already pays to the Portal instead of a second subscription", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    await signIn(owner);
    stripeAnswers({ id: "cus_new", url: "https://billing.stripe.com/p/1" });
    await db.insert(shopSubscriptions).values({
      shopId: shop.id,
      stripeCustomerId: "cus_paid",
    });
    await applyBillingEffect(db, {
      kind: "subscription_changed",
      customerId: "cus_paid",
      subscriptionId: "sub_paid",
      status: "active",
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      currency: "usd",
      shopIdClaim: shop.id,
      occurredAt: new Date("2026-10-01T00:00:00Z"),
    });
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "https://billing.stripe.com/p/1",
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.stripe.com/v1/billing_portal/sessions",
    );
  });
});

describe("one subscription per shop", () => {
  async function linkedWithoutStatus() {
    const ctx = await context();
    configure();
    await ctx.signIn(ctx.owner);
    await ctx.db.insert(shopSubscriptions).values({
      shopId: ctx.shop.id,
      stripeCustomerId: "cus_paid",
      stripeSubscriptionId: "sub_linked",
    });
    return ctx;
  }

  it("sends a shop whose subscription is linked but not yet described to the Portal", async () => {
    await linkedWithoutStatus();
    stripeAnswers({ url: "https://billing.stripe.com/p/1" });
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "https://billing.stripe.com/p/1",
    );
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://api.stripe.com/v1/billing_portal/sessions",
    );
  });

  it("sends a shop with an incomplete subscription to the Portal too", async () => {
    const { db, shop } = await linkedWithoutStatus();
    await db
      .update(shopSubscriptions)
      .set({ stripeStatus: "incomplete" })
      .where(eq(shopSubscriptions.shopId, shop.id));
    stripeAnswers({ url: "https://billing.stripe.com/p/1" });
    await redirectedTo(() => startBillingCheckoutAction());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("billing_portal");
  });

  it("expires the Checkout another tab left open before opening its own", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    await signIn(owner);
    await db.insert(shopSubscriptions).values({ shopId: shop.id, stripeCustomerId: "cus_a" });
    await recordShopCheckoutSession(db, shop.id, { previous: null, sessionId: "cs_old" });
    const bodies = [
      { status: "open" },
      { status: "expired" },
      { id: "cs_new", url: "https://checkout.stripe.com/c/new" },
    ];
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify(bodies.shift()), { status: 200 }),
    );
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "https://checkout.stripe.com/c/new",
    );
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "https://api.stripe.com/v1/checkout/sessions/cs_old",
      "https://api.stripe.com/v1/checkout/sessions/cs_old/expire",
      "https://api.stripe.com/v1/checkout/sessions",
    ]);
    expect((await getShopSubscription(db, shop.id))?.stripeCheckoutSessionId).toBe("cs_new");
  });

  it("opens no second Checkout while the first one's payment is still on its way", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    await signIn(owner);
    await db.insert(shopSubscriptions).values({ shopId: shop.id, stripeCustomerId: "cus_a" });
    await recordShopCheckoutSession(db, shop.id, { previous: null, sessionId: "cs_paid" });
    stripeAnswers({ status: "complete" });
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=pending",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses when Stripe hands back a customer another shop already holds", async () => {
    const { db, owner, signIn } = await context();
    configure();
    await signIn(owner);
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-billing-action", timezone: "UTC" })
      .returning({ id: shops.id });
    await db
      .insert(shopSubscriptions)
      .values({ shopId: other?.id ?? "", stripeCustomerId: "cus_x" });
    stripeAnswers({ id: "cus_x" });
    expect(await redirectedTo(() => startBillingCheckoutAction())).toBe(
      "/shop/blue-mantis/settings/billing?notice=unavailable",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Cancel plan", () => {
  it("opens the Portal's cancel flow on the shop's own subscription, whatever the form says", async () => {
    const { db, shop, owner, signIn } = await context();
    configure();
    await signIn(owner);
    stripeAnswers({ url: "https://billing.stripe.com/p/cancel" });
    await db.insert(shopSubscriptions).values({
      shopId: shop.id,
      stripeCustomerId: "cus_paid",
      stripeSubscriptionId: "sub_paid",
      stripeStatus: "active",
    });
    const form = new FormData();
    form.set("intent", "cancel");
    form.set("subscription", "sub_someone_else");
    expect(await redirectedTo(() => openBillingPortalAction(form))).toBe(
      "https://billing.stripe.com/p/cancel",
    );
    const body = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.get("customer")).toBe("cus_paid");
    expect(body.get("flow_data[subscription_cancel][subscription]")).toBe("sub_paid");
  });

  it("has nothing to open for a shop with no customer yet", async () => {
    const { owner, signIn } = await context();
    configure();
    await signIn(owner);
    expect(await redirectedTo(() => openBillingPortalAction(new FormData()))).toBe(
      "/shop/blue-mantis/settings/billing?notice=unavailable",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
