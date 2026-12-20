import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import { checkoutsOfEitherPurpose, shops, tripsWithDeleted } from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import { closePricingMonth } from "./pricing-volume";

const TERMS = { plan: "percent_of_volume", monthlyCents: 0, basisPoints: 300 } as const;
afterEach(() => vi.unstubAllEnvs());

describe("free-term money held at a later close", () => {
  it("stays free after the free term is withdrawn while its evidence is still missing", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Held Free", slug: "held-free", timezone: "UTC" })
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
        stripeAccountId: "acct_hf",
        stripeSessionId: "cs_hf",
        totalCents: 100_000,
        amountPerDiverCents: 100_000,
        status: "completed",
        completedAt: new Date("2031-06-15T12:00:00Z"),
        settledTotalCents: null,
        taxCents: 0,
      })
      .returning();
    if (!checkout) throw new Error("checkout");
    vi.stubEnv("DIVEDAY_CLOCK", "2031-10-02T12:00:00Z");
    const close = (month: number, freeUntil: Date) =>
      closePricingMonth(db, {
        shopId: shop.id,
        month: { year: 2031, month },
        timeZone: "UTC",
        terms: TERMS,
        freeUntil,
        currency: "usd",
      });
    await expect(close(6, new Date("2031-07-01T00:00:00Z"))).resolves.toMatchObject({
      volumeCents: 0,
      heldCheckouts: [],
    });
    const subscribedAt = new Date("2031-01-01T00:00:00Z");
    const july = await close(7, subscribedAt);
    await db
      .update(checkoutsOfEitherPurpose)
      .set({ settledTotalCents: 100_000 })
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    await db.transaction((tx) => recordCheckoutCollection(tx, shop.id, checkout.id));
    const august = await close(8, subscribedAt);
    expect({ july: july.heldCheckouts, august: august.volumeCents }).toEqual({
      july: [],
      august: 0,
    });
  });
});
