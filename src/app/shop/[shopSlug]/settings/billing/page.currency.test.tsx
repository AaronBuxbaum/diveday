import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SectionCard } from "@/components/ui/card";
import { shopSubscriptions, shops } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { reseedShopMoneyInCurrency } from "@/db/shop-setup/shops.test-support";
import { STAFF_MESSAGES } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { drawnInPlace } from "@/test/element-of";
import { findElements } from "@/test/jsx-inspect";
import { seedCollectionBilling } from "@/test/shop-facts/collection-billing";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

import { mustExist } from "@/lib/platform/must-exist";
import { signInAsPerson } from "@/test/harness";
import BillingSettingsPage from "./page";

const COPY = STAFF_MESSAGES["en-US"].billing;

afterEach(() => {
  vi.unstubAllEnvs();
});

function configure(percentPrices: string) {
  vi.stubEnv("BILLING_STRIPE_SECRET_KEY", "sk_test_billing");
  vi.stubEnv("BILLING_STRIPE_WEBHOOK_SECRET", "whsec_billing");
  vi.stubEnv("BILLING_STRIPE_PRICE_ID", "price_monthly");
  vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_ID", "price_metered");
  vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_IDS", percentPrices);
  vi.stubEnv("BILLING_STRIPE_PERCENT_METER_EVENT", "diveday_fee_cents");
  vi.stubEnv("PRICING_BASIS_POINTS", "300");
}

async function rendered() {
  const shop = await getShopBySlug(ctx.db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const personId = await seededStaffPersonId(ctx.db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId, { claims: { roles: ["owner", "manager"] } });
  const tree = drawnInPlace(
    await BillingSettingsPage({
      params: Promise.resolve({ shopSlug: "blue-mantis" }),
      searchParams: Promise.resolve({}),
    }),
    new Set(["PercentFees", "ManageBilling"]),
  );
  const [card] = findElements<{ description?: unknown }>(tree, SectionCard);
  return {
    shop,
    personId,
    description: mustExist(card, "the billing card").props.description,
    lines: findElements<{ children?: unknown }>(tree, "p").map((p) => String(p.props.children)),
  };
}

describe("the Billing page for a shop whose one currency is not dollars", () => {
  it("bills its fee in yen with no word about the currency", async () => {
    configure("jpy:price_metered_jpy");
    const { shop, personId } = await rendered();
    await seedCollectionBilling(ctx.db, shop, personId, nowDate());

    const { description, lines } = await rendered();

    expect(description).toBeUndefined();
    expect(lines.some((line) => line.includes("¥7,000"))).toBe(true);
    expect(lines.some((line) => /currenc|conver/i.test(line))).toBe(false);
  });

  it("states the base fee in yen, the amount Checkout charges", async () => {
    configure("jpy:price_metered_jpy");
    vi.stubEnv("PRICING_MONTHLY_CENTS", "2900");
    const { shop } = await rendered();
    await reseedShopMoneyInCurrency(ctx.db, shop.id, "jpy");
    await ctx.db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));

    const { description, lines } = await rendered();

    expect(description).toBeUndefined();
    expect(lines).toContain("DiveDay, 3% of money recorded as received plus ¥4,700 a month");
  });

  it("keeps a live subscription's base fee in the currency it was sold in", async () => {
    configure("jpy:price_metered_jpy");
    const { shop } = await rendered();
    await reseedShopMoneyInCurrency(ctx.db, shop.id, "jpy");
    await ctx.db.insert(shopSubscriptions).values({
      shopId: shop.id,
      pricingPlan: "percent_of_volume",
      pricingPlanSource: "assigned",
      planMonthlyCents: 2_900,
      planBasisPoints: 300,
      stripeCustomerId: "cus_eur",
      stripeSubscriptionId: "sub_eur",
      stripeStatus: "active",
      subscriptionCurrency: "eur",
    });

    const { lines } = await rendered();

    expect(lines).toContain("DiveDay, 3% of money recorded as received plus €27 a month");
  });

  it("says plainly that billing for its plan is not on while its currency has no price", async () => {
    configure("eur:price_metered_eur");
    const { shop, personId } = await rendered();
    await seedCollectionBilling(ctx.db, shop, personId, nowDate());

    const { description, lines } = await rendered();

    expect(description).toBe(COPY.plan.percentNotConfigured);
    expect(lines.some((line) => line.includes("¥7,000"))).toBe(true);
  });
});
