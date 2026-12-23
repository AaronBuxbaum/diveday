import { and, count, eq, gt, isNotNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { pricingVolumeStatements, setupRequests, shopSubscriptions, shops } from "@/db/schema";
import { realShop } from "@/features/reports/founder-metrics";
import { PRICING_PLANS, type PricingPlan } from "@/lib/money/billing/pricing-plans";
import type { ShopCurrency } from "@/lib/money/money";

/** Billing performance by the plan each shop currently holds; real shops only. */
export type PricingPlanRow = {
  plan: PricingPlan;
  setupRequests: number;
  shops: number;
  cardsAdded: number;
  firstPaid: number;
  activeNow: number;
  canceled: number;
  /** Per currency, never added together; null where Stripe has not named the subscription's. */
  revenue: Array<{ currency: ShopCurrency | null; cents: number; payingShops: number }>;
  volume: Array<{ currency: ShopCurrency; cents: number }>;
};

export async function pricingByPlan(db: DbExecutor): Promise<PricingPlanRow[]> {
  const plan = sql<PricingPlan>`${shopSubscriptions.pricingPlan}`;
  const requests = await db
    .select({ plan: setupRequests.pricingPlan, count: count() })
    .from(setupRequests)
    .where(isNotNull(setupRequests.pricingPlan))
    .groupBy(setupRequests.pricingPlan);
  const shopRows = await db
    .select({
      plan,
      shops: count(),
      cardsAdded: sql<number>`count(*) filter (where ${shopSubscriptions.stripeSubscriptionId} is not null)`,
      firstPaid: sql<number>`count(*) filter (where ${shopSubscriptions.firstPaidAt} is not null)`,
      activeNow: sql<number>`count(*) filter (where ${shopSubscriptions.stripeStatus} in ('active', 'trialing', 'past_due'))`,
      canceled: sql<number>`count(*) filter (where ${shopSubscriptions.stripeStatus} = 'canceled')`,
    })
    .from(shopSubscriptions)
    .innerJoin(shops, eq(shops.id, shopSubscriptions.shopId))
    .where(and(realShop(), sql`${plan} is not null`))
    .groupBy(plan);
  const revenueRows = await db
    .select({
      plan,
      currency: shopSubscriptions.subscriptionCurrency,
      cents: sql<string>`sum(${shopSubscriptions.paidTotalCents})`,
      payingShops: count(),
    })
    .from(shopSubscriptions)
    .innerJoin(shops, eq(shops.id, shopSubscriptions.shopId))
    .where(and(realShop(), sql`${plan} is not null`, gt(shopSubscriptions.paidTotalCents, 0)))
    .groupBy(plan, shopSubscriptions.subscriptionCurrency)
    .orderBy(shopSubscriptions.subscriptionCurrency);
  const volumeRows = await db
    .select({
      plan,
      currency: pricingVolumeStatements.currency,
      cents: sql<string>`sum(${pricingVolumeStatements.volumeCents})`,
    })
    .from(pricingVolumeStatements)
    .innerJoin(shopSubscriptions, eq(shopSubscriptions.shopId, pricingVolumeStatements.shopId))
    .innerJoin(shops, eq(shops.id, pricingVolumeStatements.shopId))
    .where(realShop())
    .groupBy(plan, pricingVolumeStatements.currency)
    .orderBy(pricingVolumeStatements.currency);

  return PRICING_PLANS.map((pricingPlan) => {
    const shopRow = shopRows.find((row) => row.plan === pricingPlan);
    return {
      plan: pricingPlan,
      setupRequests: Number(requests.find((row) => row.plan === pricingPlan)?.count ?? 0),
      shops: Number(shopRow?.shops ?? 0),
      cardsAdded: Number(shopRow?.cardsAdded ?? 0),
      firstPaid: Number(shopRow?.firstPaid ?? 0),
      activeNow: Number(shopRow?.activeNow ?? 0),
      canceled: Number(shopRow?.canceled ?? 0),
      revenue: revenueRows
        .filter((row) => row.plan === pricingPlan)
        .map((row) => ({
          currency: row.currency,
          cents: Number(row.cents),
          payingShops: Number(row.payingShops),
        })),
      volume: volumeRows
        .filter((row) => row.plan === pricingPlan)
        .map((row) => ({ currency: row.currency, cents: Number(row.cents) })),
    };
  });
}
