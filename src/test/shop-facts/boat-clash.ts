import { and, eq, gte, isNull, or } from "drizzle-orm";
import type { getDb } from "@/db/client";
import { boats, trips, tripsWithDeleted } from "@/db/schema/index";
import { moveTrip } from "@/db/trips/trips";
import { HOUR_MS } from "@/lib/time/clock";

/**
 * **Two departures on one hull at the same hours** (H-20260916-may-one-hull-carry): the
 * first two upcoming departures that do not overlap are put on the shop's
 * first boat, then the later one is moved onto the earlier one. Returns the
 * departure that moved and the one it landed on.
 */
export async function slideOneDepartureOntoAnotherHull(
  db: Awaited<ReturnType<typeof getDb>>,
  shopId: string,
  now: Date,
): Promise<{ tripId: string; otherTitle: string } | null> {
  const [hull] = await db
    .select({ id: boats.id })
    .from(boats)
    .where(and(eq(boats.shopId, shopId), isNull(boats.deletedAt)))
    .orderBy(boats.name);
  if (!hull) return null;
  const upcoming = await db
    .select({ id: trips.id, title: trips.title, startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, new Date(now.getTime() + HOUR_MS)),
      ),
    )
    .orderBy(trips.startsAt, trips.title, trips.id);
  const [host] = upcoming;
  const mover = upcoming.find(
    (trip) => trip.id !== host?.id && host && trip.startsAt >= host.endsAt,
  );
  if (!host || !mover) return null;
  const outcome = await moveTrip(db, shopId, mover.id, host.startsAt, {
    beforeMove: async (tx) => {
      const assigned = await tx
        .update(tripsWithDeleted)
        .set({ boatId: hull.id })
        .where(
          and(
            eq(tripsWithDeleted.shopId, shopId),
            eq(tripsWithDeleted.status, "scheduled"),
            isNull(tripsWithDeleted.deletedAt),
            or(
              and(
                eq(tripsWithDeleted.id, host.id),
                eq(tripsWithDeleted.startsAt, host.startsAt),
                eq(tripsWithDeleted.endsAt, host.endsAt),
              ),
              eq(tripsWithDeleted.id, mover.id),
            ),
          ),
        )
        .returning({ id: tripsWithDeleted.id });
      if (assigned.length !== 2)
        throw new Error("boat-clash fixture trips changed before the move");
    },
  });
  if (!outcome.ok) return null;
  return { tripId: mover.id, otherTitle: host.title };
}
