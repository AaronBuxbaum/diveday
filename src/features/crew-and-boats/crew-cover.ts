import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { people, tripAssignments, trips } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/** Takes nobody off the boat: an owner or manager does (ADR 20260902-crew-requests-and-blackouts). */
export async function setCrewCoverAsked(
  db: AppDb,
  input: { shopId: string; tripId: string; personId: string; asked: boolean; now?: Date },
): Promise<"saved" | "not_on_crew" | "departed"> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    await lockCrewSchedule(tx, input.shopId, "crew");
    const [assigned] = await tx
      .select({ startsAt: trips.startsAt, coverAskedAt: tripAssignments.coverAskedAt })
      .from(tripAssignments)
      .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
      .innerJoin(people, eq(people.id, tripAssignments.personId))
      .where(
        and(
          eq(tripAssignments.tripId, input.tripId),
          eq(tripAssignments.personId, input.personId),
          eq(trips.shopId, input.shopId),
          eq(trips.status, "scheduled"),
          eq(people.shopId, input.shopId),
        ),
      )
      .limit(1);
    if (!assigned) return "not_on_crew";
    if (hasSailed(assigned.startsAt, now)) return "departed";
    await tx
      .update(tripAssignments)
      .set({ coverAskedAt: input.asked ? (assigned.coverAskedAt ?? now) : null })
      .where(
        and(
          eq(tripAssignments.shopId, input.shopId),
          eq(tripAssignments.tripId, input.tripId),
          eq(tripAssignments.personId, input.personId),
        ),
      );
    return "saved";
  });
}
