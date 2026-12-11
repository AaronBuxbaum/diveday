import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { trips, tripsWithDeleted } from "@/db/schema/index";
import { heldSeatCounts } from "@/db/trips/trips";

/** Keep every two-person party-waiver visual capture inside the walk-in capacity. */
export async function makeRoomForPartyWaiverCaptures(
  db: AppDb,
  shopId: string,
): Promise<{ tripId: string; capacity: number } | null> {
  const [trip] = await db
    .select({ id: trips.id, capacity: trips.capacity })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.title, "Morning Two-Tank — Molasses Reef"),
        eq(trips.status, "scheduled"),
      ),
    )
    .orderBy(trips.startsAt)
    .limit(1);
  if (!trip) return null;

  // Leave room for all four two-person captures after the roster already aboard.
  const held = await heldSeatCounts(db, shopId, trip.id);
  const capacity = Math.max(trip.capacity, held.aboard + 12);
  if (capacity !== trip.capacity) {
    await db.update(tripsWithDeleted).set({ capacity }).where(eq(tripsWithDeleted.id, trip.id));
  }
  return { tripId: trip.id, capacity };
}
