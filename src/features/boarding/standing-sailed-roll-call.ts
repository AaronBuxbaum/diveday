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
  const {
    mark: diver,
    newer: newerDiver,
    newerIsLater: diverIsLater,
  } = markWithNewer(seatMarks, "sailed_diver_event");
  const {
    mark: crew,
    newer: newerCrew,
    newerIsLater: crewIsLater,
  } = markWithNewer(crewMarks, "sailed_crew_event");

  const diverHasNewerAtCheckpoint = db
    .select({ one: sql`1` })
    .from(newerDiver)
    .where(
      and(
        eq(newerDiver.shopId, diver.shopId),
        eq(newerDiver.tripId, diver.tripId),
        eq(newerDiver.bookingId, diver.bookingId),
        eq(newerDiver.checkpoint, diver.checkpoint),
        sql`coalesce(${newerDiver.meetingDay}, 0) = coalesce(${diver.meetingDay}, 0)`,
        diverIsLater,
      ),
    );
  const diverEvidence = db
    .select({ one: sql`1` })
    .from(diver)
    .where(
      and(
        eq(diver.shopId, tripsWithDeleted.shopId),
        eq(diver.tripId, tripsWithDeleted.id),
        or(
          eq(diver.status, "boarded"),
          and(eq(diver.status, "not_boarded"), ne(diver.checkpoint, "departure")),
        ),
        notExists(diverHasNewerAtCheckpoint),
      ),
    );

  const crewHasNewerAtCheckpoint = db
    .select({ one: sql`1` })
    .from(newerCrew)
    .where(
      and(
        eq(newerCrew.shopId, crew.shopId),
        eq(newerCrew.tripId, crew.tripId),
        eq(newerCrew.crewPersonId, crew.crewPersonId),
        eq(newerCrew.checkpoint, crew.checkpoint),
        sql`coalesce(${newerCrew.meetingDay}, 0) = coalesce(${crew.meetingDay}, 0)`,
        crewIsLater,
      ),
    );
  const crewEvidence = db
    .select({ one: sql`1` })
    .from(crew)
    .where(
      and(
        eq(crew.shopId, tripsWithDeleted.shopId),
        eq(crew.tripId, tripsWithDeleted.id),
        or(
          eq(crew.status, "boarded"),
          and(eq(crew.status, "not_boarded"), ne(crew.checkpoint, "departure")),
        ),
        notExists(crewHasNewerAtCheckpoint),
      ),
    );

  return or(exists(diverEvidence), exists(crewEvidence));
}
