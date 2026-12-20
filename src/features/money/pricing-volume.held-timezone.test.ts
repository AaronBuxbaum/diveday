import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import { checkoutsOfEitherPurpose, shops, tripsWithDeleted } from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import { closePricingMonth } from "./pricing-volume";

const TERMS = { plan: "percent_of_volume", monthlyCents: 0, basisPoints: 300 } as const;
afterEach(() => vi.unstubAllEnvs());

describe("a held checkout after the shop corrects its time zone", () => {
  it("is still billed once its evidence arrives", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Held Zone", slug: "held-zone", timezone: "UTC" })
      .returning();
    if (!shop) throw new Error("shop");
    const [trip] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title: "Reef",
        startsAt: new Date("2031-09-01T12:00:00Z"),
        endsAt: new Date("2031-09-01T15:00:00Z"),
        capacity: 8,
      })
      .returning();
    if (!trip) throw new Error("trip");
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        tripId: trip.id,
        currency: "usd",
        stripeAccountId: "acct_hz",
        stripeSessionId: "cs_hz",
        totalCents: 100_000,
        amountPerDiverCents: 100_000,
        status: "completed",
        completedAt: new Date("2031-06-30T22:00:00Z"),
        settledTotalCents: null,
        taxCents: 0,
      })
      .returning();
    if (!checkout) throw new Error("checkout");
    vi.stubEnv("DIVEDAY_CLOCK", "2031-10-02T12:00:00Z");
    const close = (month: number, timeZone: string) =>
      closePricingMonth(db, {
        shopId: shop.id,
        month: { year: 2031, month },
        timeZone,
        terms: TERMS,
        freeUntil: null,
        currency: "usd",
      });
    const june = await close(6, "UTC");
    expect(june.heldCheckouts).toEqual([checkout.id]);
    await close(7, "UTC");
    await db.update(shops).set({ timezone: "Pacific/Auckland" }).where(eq(shops.id, shop.id));
    await db
      .update(checkoutsOfEitherPurpose)
      .set({ settledTotalCents: 100_000 })
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    await db.transaction((tx) => recordCheckoutCollection(tx, shop.id, checkout.id));
    const august = await close(8, "Pacific/Auckland");
    expect(august.volumeCents).toBe(100_000);
  });
});
