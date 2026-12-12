import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { shopSubscriptions, shops } from "@/db/schema";
import { getBillingPercentMonth } from "@/features/money/billing-page";
import { shopPricing } from "@/features/money/shop-subscriptions";
import { DEFAULT_PRICING_CONFIG } from "@/lib/money/billing/pricing-plans";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { seedCollectionBilling } from "./collection-billing";

const ctx = fileScopedShopContext();
describe("collection billing in a shop whose one currency is not dollars", () => {
  it("builds real closed yen credit statements, which automatic billing does not charge", async () => {
    const { db, shop } = ctx;
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const now = nowDate();
    await db
      .insert(shopSubscriptions)
      .values({ shopId: shop.id, pricingPlan: "flat_monthly", pricingPlanSource: "assigned" })
      .onConflictDoUpdate({
        target: shopSubscriptions.shopId,
        set: { pricingPlan: "flat_monthly", pricingPlanSource: "assigned" },
      });
    const fact = await seedCollectionBilling(db, shop, owner, now);
    expect(fact).toMatchObject({ currency: "jpy", currentCents: 7_000, priorCreditCents: 150 });
    const [stored] = await db
      .select({ currency: shops.currency })
      .from(shops)
      .where(eq(shops.id, shop.id));
    expect(stored?.currency).toBe("jpy");
    expect(
      shopPricing(
        (
          await db.select().from(shopSubscriptions).where(eq(shopSubscriptions.shopId, shop.id))
        )[0] ?? null,
        DEFAULT_PRICING_CONFIG,
      ),
    ).toMatchObject({ plan: "percent_of_volume", monthlyCents: 0, basisPoints: 300 });
    const wall = utcToWallTime(now, shop.timezone);
    const rows = await getBillingPercentMonth(
      db,
      shop.id,
      { year: wall.year, month: wall.month },
      shop.timezone,
      null,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      currency: "jpy",
      volumeCents: 7_000,
      statement: { currency: "jpy", feeCents: 150, refundCreditCents: 150 },
      pendingEvidence: false,
    });
  });
});
