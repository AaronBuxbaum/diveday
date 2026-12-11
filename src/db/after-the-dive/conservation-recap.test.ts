import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripConservation, tripsWithDeleted } from "@/db/schema";
import { DEMO_RECAP_BOOKING_ID } from "@/db/seed/identifiers";
import { getRecapPageData } from "@/features/after-the-dive/recap/store";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { returnTheConservationRecap } from "@/test/shop-facts/recap-states";

const ctx = fileScopedShopContext({ history: true });

describe("conservation in the actual recap reader", () => {
  it("seeds eight distinct returned departures, leaving the pinned future boat unannotated", async () => {
    const { db, shop } = ctx;
    const seeded = await db
      .select({
        tripId: tripsWithDeleted.id,
        endsAt: tripsWithDeleted.endsAt,
        status: tripsWithDeleted.status,
        isRehearsal: tripsWithDeleted.isRehearsal,
        deletedAt: tripsWithDeleted.deletedAt,
      })
      .from(tripConservation)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripConservation.tripId))
      .where(eq(tripConservation.shopId, shop.id));
    expect(seeded).toHaveLength(8);
    expect(new Set(seeded.map(({ tripId }) => tripId)).size).toBe(8);
    for (const departure of seeded) {
      expect(hasReturned(departure.endsAt, nowDate())).toBe(true);
      expect(departure.status).toBe("scheduled");
      expect(departure.isRehearsal).toBe(false);
      expect(departure.deletedAt).toBeNull();
    }
    const [pinned] = await db
      .select({ id: tripsWithDeleted.id, endsAt: tripsWithDeleted.endsAt })
      .from(tripsWithDeleted)
      .innerJoin(bookings, eq(bookings.tripId, tripsWithDeleted.id))
      .where(and(eq(bookings.id, DEMO_RECAP_BOOKING_ID), eq(tripsWithDeleted.shopId, shop.id)));
    if (!pinned) throw new Error("Pinned recap departure missing");
    expect(pinned.endsAt.getTime()).toBeGreaterThan(nowDate().getTime());
    expect(seeded.map(({ tripId }) => tripId)).not.toContain(pinned.id);
    const data = await getRecapPageData(db, DEMO_RECAP_BOOKING_ID);
    expect(data?.conservation).toEqual([]);
  });

  it("publishes a recorded returned fact and uses the recap's injected clock", async () => {
    const { db, shop } = ctx;
    await returnTheConservationRecap(db, shop.id, nowDate());
    const [trip] = await db
      .select({ endsAt: tripsWithDeleted.endsAt })
      .from(tripsWithDeleted)
      .innerJoin(bookings, eq(bookings.tripId, tripsWithDeleted.id))
      .where(and(eq(bookings.id, DEMO_RECAP_BOOKING_ID), eq(tripsWithDeleted.shopId, shop.id)));
    if (!trip) throw new Error("Pinned recap departure missing");
    const early = await getRecapPageData(
      db,
      DEMO_RECAP_BOOKING_ID,
      undefined,
      new Date(trip.endsAt.getTime() - 60_000),
    );
    expect(early?.conservation).toEqual([]);
    const returned = await getRecapPageData(
      db,
      DEMO_RECAP_BOOKING_ID,
      undefined,
      new Date(trip.endsAt.getTime() + DAY_MS),
    );
    expect(returned?.conservation).toEqual([
      expect.objectContaining({ kind: "litter_kg", quantity: 1.8, location: "Molasses Reef" }),
    ]);
  });
});
