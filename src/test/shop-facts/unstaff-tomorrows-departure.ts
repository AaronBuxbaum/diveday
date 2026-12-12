import { and, eq, gte, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, tripAssignments, tripsWithDeleted } from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { HOUR_MS } from "@/lib/time/clock";

/**
 * **A departure this week the shop no longer has crew for** — the loud state
 * the staffing week exists to put in front of a manager (ADR
 * 20260827-the-shops-shelves, decision 3), on a boat the seed *had* crewed.
 * The same call `seed/front-desk.ts` makes about its `succeeded` payment: a
 * demo permanently short-handed is a worse demo, so this is opt-in.
 *
 * Tomorrow's departure rather than today's: today's boat is the one Today, the
 * close-out and the check-in counter all read, and pulling its crew would move
 * captures that have nothing to do with this one. Tomorrow's still lands in a
 * column of the same week the staffing grid draws.
 *
 * **With divers on it**, or the capture photographs nothing: an empty boat has
 * nobody to supervise and raises no gap anywhere (`divemasterRatioGap`,
 * src/features/crew-and-boats/divemaster-ratio.ts) — the same reason the staffing week is silent
 * about a departure that has not sold a seat yet.
 */
export async function unstaffTomorrowsDeparture(
  db: AppDb,
  shopId: string,
  now: Date,
): Promise<void> {
  const tomorrow = new Date(now.getTime() + 24 * HOUR_MS);
  const [departure] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .innerJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), seatNotCancelled))
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.startsAt, tomorrow),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(tripsWithDeleted.startsAt)
    .limit(1);
  if (!departure) return;
  // Straight off the assignment rows: `setTripCrew` refuses to leave a course
  // session with nobody on the ratio, and the state being photographed is
  // precisely a boat with nobody on it.
  await db.delete(tripAssignments).where(eq(tripAssignments.tripId, departure.id));
}
