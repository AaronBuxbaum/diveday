import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  peopleWithRemoved,
  pricingVolumeStatements,
  shopSubscriptions,
  shops,
  userAccounts,
} from "@/db/schema";
import { recordSetupRequest } from "@/features/reports/funnel";
import { unseededTestDb } from "@/test/db";
import { pricingByPlan } from "./pricing-report";

const PAID_AT = new Date("2031-06-15T12:00:00Z");
let seq = 0;

async function shopOn(
  db: AppDb,
  values: Partial<typeof shopSubscriptions.$inferInsert>,
  options: { isDemo?: boolean; login?: boolean; currency?: "usd" | "jpy" } = {},
) {
  seq += 1;
  const [shop] = await db
    .insert(shops)
    .values({
      name: "Arm Shop",
      slug: `plan-shop-${seq}`,
      timezone: "UTC",
      isDemo: options.isDemo ?? false,
      currency: options.currency ?? "usd",
    })
    .returning();
  if (!shop) throw new Error("shop insert failed");
  if (options.login ?? true) {
    const [owner] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Owner" })
      .returning();
    if (!owner) throw new Error("person insert failed");
    await db
      .insert(userAccounts)
      .values({ personId: owner.id, email: `plan-${seq}@example.test`, hashedPassword: "x" });
  }
  await db.insert(shopSubscriptions).values({ shopId: shop.id, ...values });
  return shop.id;
}

describe("pricingByPlan", () => {
  it("counts each plan's funnel, revenue and volume, real shops only", async () => {
    const db = await unseededTestDb();
    const request = {
      shopName: "X",
      region: "Y",
      currentSystem: "paper",
      contactName: "Z",
      email: "z@example.test",
      phone: null,
      source: "pricing",
      locale: "en-US",
    } as const;
    await recordSetupRequest(db, { ...request, pricingPlan: "percent_of_volume" });
    await recordSetupRequest(db, { ...request, pricingPlan: "percent_of_volume" });
    await recordSetupRequest(db, { ...request, pricingPlan: "flat_monthly" });
    await recordSetupRequest(db, request);

    const flat = {
      pricingPlan: "flat_monthly",
      pricingPlanSource: "assigned",
      assignedPricingPlan: "flat_monthly",
    } as const;
    const percent = {
      pricingPlan: "percent_of_volume",
      pricingPlanSource: "assigned",
      assignedPricingPlan: "percent_of_volume",
    } as const;
    await shopOn(db, {
      ...flat,
      stripeSubscriptionId: "sub_1",
      stripeStatus: "active",
      subscriptionCurrency: "usd",
      firstPaidAt: PAID_AT,
      paidTotalCents: 19_800,
    });
    await shopOn(db, {
      ...flat,
      stripeSubscriptionId: "sub_2",
      stripeStatus: "canceled",
      subscriptionCurrency: "usd",
      firstPaidAt: PAID_AT,
      paidTotalCents: 9_900,
    });
    await shopOn(db, flat);
    const paying = await shopOn(db, {
      ...percent,
      stripeSubscriptionId: "sub_3",
      stripeStatus: "active",
      subscriptionCurrency: "usd",
      firstPaidAt: PAID_AT,
      paidTotalCents: 4_500,
    });
    const yen = await shopOn(
      db,
      {
        ...percent,
        stripeSubscriptionId: "sub_4",
        stripeStatus: "active",
        subscriptionCurrency: "jpy",
        firstPaidAt: PAID_AT,
        paidTotalCents: 3_000,
      },
      { currency: "jpy" },
    );
    // A hand-set deal counts under the plan the shop actually holds.
    await shopOn(db, { ...percent, pricingPlan: "flat_monthly", pricingPlanSource: "override" });
    // Never counted: a demo, and a row nobody can sign into.
    await shopOn(db, { ...flat, paidTotalCents: 99_900 }, { isDemo: true });
    await shopOn(db, { ...flat, paidTotalCents: 99_900 }, { login: false });
    await db.insert(pricingVolumeStatements).values({
      shopId: paying,
      month: "2031-06-01",
      coversFrom: new Date("2031-06-01T00:00:00Z"),
      coversTo: new Date("2031-07-01T00:00:00Z"),
      volumeCents: 150_000,
      basisPoints: 300,
      feeCents: 4_500,
      stripeMeterIdentifier: "id",
    });
    await db.insert(pricingVolumeStatements).values([
      {
        shopId: yen,
        month: "2031-05-01",
        coversFrom: new Date("2031-05-01T00:00:00Z"),
        coversTo: new Date("2031-06-01T00:00:00Z"),
        currency: "jpy",
        volumeCents: 60_000,
        basisPoints: 300,
        feeCents: 1_800,
        stripeMeterIdentifier: "id-jpy-5",
      },
      {
        shopId: yen,
        month: "2031-06-01",
        coversFrom: new Date("2031-06-01T00:00:00Z"),
        coversTo: new Date("2031-07-01T00:00:00Z"),
        currency: "jpy",
        volumeCents: 40_000,
        basisPoints: 300,
        feeCents: 1_200,
        stripeMeterIdentifier: "id-jpy-6",
      },
    ]);

    expect(await pricingByPlan(db)).toEqual([
      {
        plan: "flat_monthly",
        setupRequests: 1,
        shops: 4,
        cardsAdded: 2,
        firstPaid: 2,
        activeNow: 1,
        canceled: 1,
        revenue: [{ currency: "usd", cents: 29_700, payingShops: 2 }],
        volume: [],
      },
      {
        plan: "percent_of_volume",
        setupRequests: 2,
        shops: 2,
        cardsAdded: 2,
        firstPaid: 2,
        activeNow: 2,
        canceled: 0,
        revenue: [
          { currency: "usd", cents: 4_500, payingShops: 1 },
          { currency: "jpy", cents: 3_000, payingShops: 1 },
        ],
        volume: [
          { currency: "usd", cents: 150_000 },
          { currency: "jpy", cents: 100_000 },
        ],
      },
    ]);
  });

  it("answers zeros for a plan nobody is on", async () => {
    const none = { setupRequests: 0, shops: 0, cardsAdded: 0, firstPaid: 0, activeNow: 0 };
    const empty = { ...none, canceled: 0, revenue: [], volume: [] };
    expect(await pricingByPlan(await unseededTestDb())).toEqual([
      { plan: "flat_monthly", ...empty },
      { plan: "percent_of_volume", ...empty },
    ]);
  });

  it("counts a shop that has paid one cent as paying", async () => {
    const db = await unseededTestDb();
    await shopOn(db, {
      pricingPlan: "flat_monthly",
      pricingPlanSource: "assigned",
      assignedPricingPlan: "flat_monthly",
      stripeSubscriptionId: "sub_cent",
      stripeStatus: "active",
      subscriptionCurrency: "usd",
      firstPaidAt: PAID_AT,
      paidTotalCents: 1,
    });
    const [flat] = await pricingByPlan(db);
    expect(flat?.revenue).toEqual([{ currency: "usd", cents: 1, payingShops: 1 }]);
  });
});
