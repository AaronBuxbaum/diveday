import { and, eq, exists, ne, notExists, or, sql } from "drizzle-orm";
import { markWithNewer } from "@/db/boarding/roll-call-order";
import type { DbExecutor } from "@/db/client";
import { crewMarks, seatMarks, tripsWithDeleted } from "@/db/schema/index";

/**
 * Whether the trip in the outer query has any **standing** roll-call result
 * that says someone sailed. This mirrors `standingResultMeansSailed` in
 * `src/lib/boarding/roll-call.ts`: `boarded` means sailed at any checkpoint, and
 * `not_boarded` means sailed only after a dive. A newer result at the same
 * subject/checkpoint supersedes the old one, including `cleared`.
 *
 * Booking and trip status are deliberately not part of the evidence: cancelling
 * either at a desk later cannot undo a result recorded on the boat.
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
