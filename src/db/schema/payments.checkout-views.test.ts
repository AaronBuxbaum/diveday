// @vitest-environment node
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  bookings,
  checkoutsOfEitherPurpose,
  fareCheckouts,
  peopleWithRemoved,
  shops,
  tipCheckouts,
  tripsWithDeleted,
} from "@/db/schema";
import { unseededTestDb } from "@/test/db";

async function oneCheckoutOfEachPurpose(db: AppDb) {
  const [shop] = await db
    .insert(shops)
    .values({ name: "Purpose Reef", slug: `purpose-${randomUUID()}`, timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("shop insert failed");
  const [diver] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Purpose Diver" })
    .returning();
  if (!diver) throw new Error("person insert failed");
  const startsAt = new Date("2026-10-07T13:00:00Z");
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Reef",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      capacity: 8,
    })
    .returning();
  if (!trip) throw new Error("trip insert failed");
  await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: diver.id });
  const checkout = (purpose: "fare" | "tip") => ({
    shopId: shop.id,
    tripId: trip.id,
    purpose,
    stripeAccountId: "acct_purpose",
    stripeSessionId: `cs_${purpose}_${randomUUID()}`,
    currency: "usd" as const,
    amountPerDiverCents: 5000,
    totalCents: 5000,
    expiresAt: new Date("2099-01-01T00:00:00Z"),
  });
  const [fare, tip] = await db
    .insert(checkoutsOfEitherPurpose)
    .values([checkout("fare"), checkout("tip")])
    .returning();
  if (!fare || !tip) throw new Error("checkout insert failed");
  return { shopId: shop.id, fare, tip };
}

describe("the checkout purpose views", () => {
  it("never show a tip among the fares, nor a fare among the tips", async () => {
    const db = await unseededTestDb();
    const { shopId, fare, tip } = await oneCheckoutOfEachPurpose(db);

    const fares = await db.select().from(fareCheckouts).where(eq(fareCheckouts.shopId, shopId));
    const tips = await db.select().from(tipCheckouts).where(eq(tipCheckouts.shopId, shopId));

    expect(fares.map((row) => row.id)).toEqual([fare.id]);
    expect(tips.map((row) => row.id)).toEqual([tip.id]);
  });

  it("lock the row they read", async () => {
    const db = await unseededTestDb();
    const { fare } = await oneCheckoutOfEachPurpose(db);

    const locked = await db.transaction((tx) =>
      tx.select().from(fareCheckouts).where(eq(fareCheckouts.id, fare.id)).for("update"),
    );

    expect(locked.map((row) => row.id)).toEqual([fare.id]);
  });
});
