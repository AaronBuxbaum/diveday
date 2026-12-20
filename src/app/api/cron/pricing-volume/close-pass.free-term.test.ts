import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import {
  orderLineItems,
  orders,
  peopleWithRemoved,
  pricingVolumeStatements,
  shopSubscriptions,
  shops,
  userAccounts,
} from "@/db/schema";
import { setShopFreeTerm } from "@/features/money/shop-subscriptions";
import { unseededTestDb } from "@/test/db";
import { closePercentMonths } from "./close-pass";

const ON = { monthlyCents: 0, basisPoints: 300 };
const PERCENT = { meterEventName: "diveday_fee_cents", priceIds: { usd: "price_metered" } };

function fakeProvider() {
  return {
    reportMeterEvent: vi.fn(async () => ({ status: "ok" as const, value: "reported" as const })),
    meterValueReported: vi.fn(async () => ({ status: "ok" as const, value: 0 })),
    invoiceFinalMonth: vi.fn(async () => ({ status: "ok" as const, value: "invoiced" as const })),
  };
}

describe("free-term money in a closed month", () => {
  it("stays free after the free term is withdrawn", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({
        name: "Free Shop",
        slug: "free-shop",
        timezone: "UTC",
        currency: "usd",
        createdAt: new Date("2031-01-01T00:00:00Z"),
      })
      .returning();
    if (!shop) throw new Error("shop");
    const [owner] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Owner" })
      .returning();
    if (!owner) throw new Error("owner");
    await db
      .insert(userAccounts)
      .values({ personId: owner.id, email: "free@example.test", hashedPassword: "x" });
    await db.insert(shopSubscriptions).values({
      shopId: shop.id,
      stripeCustomerId: "cus_free",
      stripeSubscriptionId: "sub_free",
      stripeStatus: "active",
      pricingPlan: "percent_of_volume",
      pricingPlanSource: "assigned",
      planMonthlyCents: 0,
      planBasisPoints: 300,
      subscribedAt: new Date("2031-01-01T00:00:00Z"),
      subscriptionCurrency: "usd",
      freeTermEndsOn: "2031-06-30",
    });
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: owner.id,
        createdByPersonId: owner.id,
        status: "paid",
        currency: "usd",
        totalCents: 100_000,
        taxCents: 0,
        amountPaidCents: 100_000,
        refundedCents: 0,
        stripeAccountId: "acct_free",
        stripeCustomerId: "cus_conn_free",
        stripeInvoiceId: "in_free",
        paidAt: new Date("2031-06-15T12:00:00Z"),
      })
      .returning();
    if (!order) throw new Error("order");
    await db.insert(orderLineItems).values({
      shopId: shop.id,
      orderId: order.id,
      kind: "rental",
      description: "rental",
      quantity: 1,
      unitAmountCents: 100_000,
    });
    vi.stubEnv("DIVEDAY_CLOCK", "2031-06-15T12:00:00Z");
    await db.transaction((tx) => recordOrderCollection(tx, shop.id, order.id));
    vi.unstubAllEnvs();

    const provider = fakeProvider();
    await closePercentMonths(db, {
      now: new Date("2031-07-02T12:00:00Z"),
      config: ON,
      provider,
      percent: PERCENT,
    });
    const [june] = await db
      .select()
      .from(pricingVolumeStatements)
      .where(eq(pricingVolumeStatements.month, "2031-06-01"));
    expect(june).toMatchObject({ volumeCents: 0, feeCents: 0 });

    await setShopFreeTerm(db, { shopSlug: "free-shop", endsOn: null });

    await closePercentMonths(db, {
      now: new Date("2031-08-02T12:00:00Z"),
      config: ON,
      provider,
      percent: PERCENT,
    });
    const [july] = await db
      .select()
      .from(pricingVolumeStatements)
      .where(eq(pricingVolumeStatements.month, "2031-07-01"));
    expect(july).toMatchObject({ volumeCents: 0, feeCents: 0 });
    expect(provider.reportMeterEvent).not.toHaveBeenCalled();
  });
});
