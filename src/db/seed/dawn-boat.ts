import { and, eq, isNull } from "drizzle-orm";
import { listTripReadiness } from "@/db/boarding/readiness";
import type { DbExecutor } from "@/db/client";
import {
  boats,
  bookings,
  executedDives,
  preDepartureCheckEvents,
  preDepartureChecklistItems,
  tripAssignments,
  tripDives,
  tripsWithDeleted,
} from "@/db/schema";
import { seatHeld } from "@/db/trips/trips-queries";
import { type RollCallCheckpoint, rollCallCheckpoints } from "@/lib/boarding/roll-call";
import { seedArrivals } from "./arrivals";
import { seedDepartureBoatSafetySnapshot } from "./boat-safety-snapshot";
import { withDemoCrewEvidence } from "./crew-evidence";
import { seedRollCallEvidence } from "./roll-call-evidence";

/**
 * Minutes after sailing that the dawn boat's n-th count was called: at the
 * dock, then a few minutes after each dive's last diver was back aboard. Sail
 * 5:30, dive 1 in 5:50 and out 6:30, count 6:35; dive 2 in 7:10 and out 7:50,
 * count 7:55; the ride home docks at 8:30 (`DEMO_DAWN_BOAT`). The last count
 * comes before the dock, never on it (domain review of layer 2).
 */
const DAWN_CHECKPOINT_MINUTES = [0, 65, 145] as const;

/** A dive's minutes in the water, and how long before its count the last diver surfaced. */
const DAWN_DIVE_MINUTES = 40;
const DAWN_EXIT_BEFORE_COUNT_MINUTES = 5;

/** When the dawn boat's n-th roll-call checkpoint was called. */
function dawnCheckpointAt(trip: { startsAt: Date }, index: number): Date {
  const minutes = DAWN_CHECKPOINT_MINUTES[index] ?? 145 + (index - 2) * 80;
  return new Date(trip.startsAt.getTime() + minutes * 60 * 1000);
}

/**
 * **The rest of the finished dawn boat's record**. Its departure log is headed "Ready to print if
 * authorities or insurers
 * ever ask", and it printed the pre-departure check as five "Not checked",
 * every crew checkpoint as "Awaiting roll call" and "No post-dive record has
 * been saved", under a Today card reading "All home · last roll call closed by
 * Sal Moretti". A crew that ran the day would have left all three, so the seed
 * writes what they would have: the checklist ticked at the dock before the
 * boat left, every crew member counted at each checkpoint, and both dives
 * logged. The divers' counts, at the same checkpoints, are
 * `seedCompletedRollCall`'s, written once their releases are on file.
 */
export async function seedDawnBoatRecord(
  db: DbExecutor,
  shopId: string,
  trip: typeof tripsWithDeleted.$inferSelect,
  recorderId: string,
): Promise<void> {
  const checkpoints = rollCallCheckpoints(trip.plannedDives);
  const minute = 60 * 1000;
  await seedDawnArrivals(db, shopId, trip, recorderId);

  // **It sailed on a hull**: with none, its
  // emergency card fell back to the shop line and its packet named no boat.
  // Mantis II, which nothing else takes out before the day's boats.
  const [dawnHull] = await db
    .select({ id: boats.id })
    .from(boats)
    .where(and(eq(boats.shopId, shopId), eq(boats.name, "Mantis II")));
  if (dawnHull) {
    await db
      .update(tripsWithDeleted)
      .set({ boatId: dawnHull.id })
      .where(eq(tripsWithDeleted.id, trip.id));
    // The papers it sailed with, kept at the checkpoint.
    await seedDepartureBoatSafetySnapshot(db, shopId, { ...trip, boatId: dawnHull.id });
  }

  // The safety check, a quarter of an hour before the lines came off.
  const items = await db
    .select({ id: preDepartureChecklistItems.id })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.shopId, shopId),
        isNull(preDepartureChecklistItems.deletedAt),
      ),
    )
    .orderBy(preDepartureChecklistItems.sortOrder);
  if (items.length > 0) {
    await db.insert(preDepartureCheckEvents).values(
      items.map((item, index) => ({
        shopId,
        tripId: trip.id,
        checklistItemId: item.id,
        recordedByPersonId: recorderId,
        status: "checked" as const,
        occurredAt: new Date(trip.startsAt.getTime() - (15 - index) * minute),
      })),
    );
  }

  // The crew half of the head count, at the same checkpoints as the divers.
  const crew = await db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, trip.id));
  const crewRows = crew.flatMap(({ personId }) =>
    checkpoints.map((checkpoint, index) => ({
      shopId,
      tripId: trip.id,
      subjectKind: "crew" as const,
      crewPersonId: personId,
      recordedByPersonId: recorderId,
      status: "boarded" as const,
      checkpoint,
      source: "live" as const,
      occurredAt: dawnCheckpointAt(trip, index),
    })),
  );
  if (crewRows.length > 0)
    await seedRollCallEvidence(db, await withDemoCrewEvidence(db, shopId, crewRows), {
      observesPrevious: false,
    });

  // Both tanks logged at the reef's ordinary depth, each dive ending a few
  // minutes before the after-dive count that closes it.
  const plan = await db
    .select({ diveNumber: tripDives.diveNumber, diveSiteId: tripDives.diveSiteId })
    .from(tripDives)
    .where(eq(tripDives.tripId, trip.id))
    .orderBy(tripDives.diveNumber);
  const firstPlannedSiteId = plan.find((dive) => dive.diveSiteId)?.diveSiteId ?? null;
  if (plan.length > 0) {
    await db.insert(executedDives).values(
      plan.map((dive) => {
        const afterDive = dawnCheckpointAt(trip, dive.diveNumber).getTime();
        return {
          shopId,
          tripId: trip.id,
          diveNumber: dive.diveNumber,
          actualSiteId: dive.diveSiteId ?? firstPlannedSiteId,
          enteredAt: new Date(
            afterDive - (DAWN_DIVE_MINUTES + DAWN_EXIT_BEFORE_COUNT_MINUTES) * minute,
          ),
          exitedAt: new Date(afterDive - DAWN_EXIT_BEFORE_COUNT_MINUTES * minute),
          maxDepthMeters: dive.diveNumber === 1 ? 14 : 10,
          recordedByPersonId: recorderId,
        };
      }),
    );
  }
}

/**
 * The completed dawn boat's roll call, written once its releases are on file
 * so readiness reads the state it sailed in. Direct inserts skip
 * `recordRollCall`, so this applies its gate itself: a diver the gate
 * would refuse (no card, a card nobody verified) was turned away at the dock,
 * one explicit `not_boarded` and nothing after it, never "boarded".
 */
export async function seedCompletedRollCall(
  db: DbExecutor,
  shopId: string,
  completedTrip: { id: string; startsAt: Date; plannedDives: number },
  rollCallRecorderId: string,
): Promise<void> {
  const readiness = await listTripReadiness(db, shopId, completedTrip.id);
  const mark = (
    bookingId: string,
    status: "boarded" | "not_boarded",
    checkpoint: RollCallCheckpoint,
    index: number,
  ) => ({
    shopId,
    tripId: completedTrip.id,
    bookingId,
    recordedByPersonId: rollCallRecorderId,
    status,
    checkpoint,
    source: "live" as const,
    occurredAt: dawnCheckpointAt(completedTrip, index),
  });
  const rows = readiness.flatMap(({ booking, readiness: result }) =>
    result.status === "ready"
      ? rollCallCheckpoints(completedTrip.plannedDives).map((checkpoint, index) =>
          mark(booking.id, "boarded", checkpoint, index),
        )
      : [mark(booking.id, "not_boarded", "departure", 0)],
  );
  if (rows.length > 0) await seedRollCallEvidence(db, rows, { observesPrevious: false });
}

/** The dawn boat's divers all came through the desk: the arrival trail. */
async function seedDawnArrivals(
  db: DbExecutor,
  shopId: string,
  trip: { id: string; startsAt: Date },
  recordedByPersonId: string,
): Promise<void> {
  const seats = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, trip.id), seatHeld));
  await seedArrivals(
    db,
    seats.map((seat) => ({
      shopId,
      tripId: trip.id,
      bookingId: seat.id,
      recordedByPersonId,
      occurredAt: new Date(trip.startsAt.getTime() - 30 * 60_000),
    })),
  );
}
