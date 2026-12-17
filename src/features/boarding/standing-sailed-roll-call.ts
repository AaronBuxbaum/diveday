import { and, eq, exists, ne, notExists, or, sql } from "drizzle-orm";
import { markWithNewer } from "@/db/boarding/roll-call-order";
import type { DbExecutor } from "@/db/client";
import { crewMarks, seatMarks, tripsWithDeleted } from "@/db/schema/index";

/**
 * Mirrors `standingResultMeansSailed`: `boarded` sails at any checkpoint, `not_boarded` only after a dive,
 * and a newer result supersedes. Booking and trip status are not evidence: a later desk cancel cannot undo the boat's record.
 */
export function tripHasStandingSailedRollCall(db: DbExecutor) {
  const diverMarks = markWithNewer(seatMarks, "sailed_diver_event");
  const crewEventMarks = markWithNewer(crewMarks, "sailed_crew_event");

  const diverHasNewerAtCheckpoint = db
    .select({ one: sql`1` })
    .from(diverMarks.newer)
    .where(
      and(
        eq(diverMarks.newer.shopId, diverMarks.mark.shopId),
        eq(diverMarks.newer.tripId, diverMarks.mark.tripId),
        eq(diverMarks.newer.bookingId, diverMarks.mark.bookingId),
        eq(diverMarks.newer.checkpoint, diverMarks.mark.checkpoint),
        sql`coalesce(${diverMarks.newer.meetingDay}, 0) = coalesce(${diverMarks.mark.meetingDay}, 0)`,
        diverMarks.newerIsLater,
      ),
    );
  const diverEvidence = db
    .select({ one: sql`1` })
    .from(diverMarks.mark)
    .where(
      and(
        eq(diverMarks.mark.shopId, tripsWithDeleted.shopId),
        eq(diverMarks.mark.tripId, tripsWithDeleted.id),
        or(
          eq(diverMarks.mark.status, "boarded"),
          and(
            eq(diverMarks.mark.status, "not_boarded"),
            ne(diverMarks.mark.checkpoint, "departure"),
          ),
        ),
        notExists(diverHasNewerAtCheckpoint),
      ),
    );

  const crewHasNewerAtCheckpoint = db
    .select({ one: sql`1` })
    .from(crewEventMarks.newer)
    .where(
      and(
        eq(crewEventMarks.newer.shopId, crewEventMarks.mark.shopId),
        eq(crewEventMarks.newer.tripId, crewEventMarks.mark.tripId),
        eq(crewEventMarks.newer.crewPersonId, crewEventMarks.mark.crewPersonId),
        eq(crewEventMarks.newer.checkpoint, crewEventMarks.mark.checkpoint),
        sql`coalesce(${crewEventMarks.newer.meetingDay}, 0) = coalesce(${crewEventMarks.mark.meetingDay}, 0)`,
        crewEventMarks.newerIsLater,
      ),
    );
  const crewEvidence = db
    .select({ one: sql`1` })
    .from(crewEventMarks.mark)
    .where(
      and(
        eq(crewEventMarks.mark.shopId, tripsWithDeleted.shopId),
        eq(crewEventMarks.mark.tripId, tripsWithDeleted.id),
        or(
          eq(crewEventMarks.mark.status, "boarded"),
          and(
            eq(crewEventMarks.mark.status, "not_boarded"),
            ne(crewEventMarks.mark.checkpoint, "departure"),
          ),
        ),
        notExists(crewHasNewerAtCheckpoint),
      ),
    );

  return or(exists(diverEvidence), exists(crewEvidence));
}
