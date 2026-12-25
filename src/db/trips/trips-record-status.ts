import { and, eq, isNull, sql } from "drizzle-orm";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordCrewRunningChange } from "@/db/crew-and-boats/crew-notices";
import { releaseUnclaimedGearReservationsForTrips } from "@/db/gear/gear";
import { trips, tripsWithDeleted } from "@/db/schema";
import type { ParticipantTermsPatch } from "@/lib/bookings/participant-terms";
import { nowDate } from "@/lib/time/clock";
import { tripChangeSnapshotsEqual, tripConditionsSnapshot } from "@/lib/trips/trip-change-events";
import { remainingTripDefaults } from "@/lib/trips/trip-defaults";
import { recordTripChangeEvent } from "./trip-change-events";
import { tripDetailsAreEditable } from "./trip-editability";
import { lockTripRevisionNotificationFence } from "./trip-revision-notification-fence";
import { heldSeatCounts } from "./trips-queries";

export type TripConditionsPatch = {
  conditionsHold?: boolean;
  conditionsSummary?: string;
  waterTemperatureC?: number;
  visibilityMeters?: number;
  surfaceConditions?: string;
  /** The staffer who published this conditions update, when known. */
  changeActorPersonId?: string | null;
};

export type SetParticipantTermsOutcome =
  | { ok: true }
  | { ok: false; reason: "not_found" | "invalid" | "finished" }
  /** Fewer diver seats than divers already booked: the seats already sold stand. */
  | { ok: false; reason: "diver_seats_below_booked"; detail: { divers: number } };

/**
 * Save a departure's snorkeler price, rider price and divers-only limit (ADR
 * 20261007-participant-types; parsed by `parseParticipantTerms`).
 *
 * Under the trip-row lock every seat-granting write takes, for the reason
 * `editTrip` refuses a capacity below the booked count: a divers-only limit
 * lowered beneath the divers already aboard would leave a manifest no rule
 * agrees with. Refused, typed, never silently clamped. The limit is also held
 * to the boat's own capacity here, against the row as it is now rather than as
 * the form saw it.
 */
export async function setTripParticipantTerms(
  db: AppDb,
  shopId: string,
  tripId: string,
  patch: ParticipantTermsPatch,
): Promise<SetParticipantTermsOutcome> {
  const outcome = await db.transaction(async (tx): Promise<SetParticipantTermsOutcome> => {
    const [trip] = await tx
      .select({
        id: tripsWithDeleted.id,
        capacity: tripsWithDeleted.capacity,
        shopDefaultFields: tripsWithDeleted.shopDefaultFields,
        snorkelerPriceCents: tripsWithDeleted.snorkelerPriceCents,
        riderPriceCents: tripsWithDeleted.riderPriceCents,
      })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, tripId),
          eq(tripsWithDeleted.shopId, shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!trip) return { ok: false, reason: "not_found" };
    if (!(await tripDetailsAreEditable(tx, shopId, tripId)))
      return { ok: false, reason: "finished" };
    if (patch.diverCapacity !== null && patch.diverCapacity > trip.capacity) {
      return { ok: false, reason: "invalid" };
    }
    if (patch.diverCapacity !== null) {
      const held = await heldSeatCounts(tx, shopId, trip.id);
      if (held.divers > patch.diverCapacity) {
        return { ok: false, reason: "diver_seats_below_booked", detail: { divers: held.divers } };
      }
    }
    await tx
      .update(tripsWithDeleted)
      .set({
        shopDefaultFields: remainingTripDefaults(trip.shopDefaultFields, trip, patch),
        snorkelerPriceCents: patch.snorkelerPriceCents,
        riderPriceCents: patch.riderPriceCents,
        diverCapacity: patch.diverCapacity,
      })
      .where(and(eq(tripsWithDeleted.id, trip.id), eq(tripsWithDeleted.shopId, shopId)));
    return { ok: true };
  });
  return outcome;
}

/**
 * Forecasts belong to the dated charter and are explicitly timestamped.
 *
 * **Deliberately never touches `trips.revision`**. A conditions
 * note is published as `SEQUENCE` by nothing: bumping the counter here would
 * re-alert every diver's calendar every time the crew typed "vis is 40ft
 * today", which is the exact notification noise the calendar boundary rules
 * out. `setTripStatus` is the same — a cancelled departure leaves the feed by
 * losing its UID, not by being re-issued at a higher revision.
 */
export async function editTripConditions(
  db: AppDb,
  shopId: string,
  tripId: string,
  patch: TripConditionsPatch,
) {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({
        conditionsHold: tripsWithDeleted.conditionsHold,
        conditionsSummary: tripsWithDeleted.conditionsSummary,
        waterTemperatureC: tripsWithDeleted.waterTemperatureC,
        visibilityMeters: tripsWithDeleted.visibilityMeters,
        surfaceConditions: tripsWithDeleted.surfaceConditions,
      })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, tripId),
          eq(tripsWithDeleted.shopId, shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!before || !(await tripDetailsAreEditable(tx, shopId, tripId)))
      return { trip: null, holdStarted: false, holdEnded: false };

    const changedAt = nowDate();
    const beforeConditions = tripConditionsSnapshot(before);
    const [trip] = await tx
      .update(tripsWithDeleted)
      .set({
        // Undefined means this conditions-only edit does not change the hold.
        conditionsHold: patch.conditionsHold,
        conditionsSummary: patch.conditionsSummary || null,
        waterTemperatureC: patch.waterTemperatureC ?? null,
        visibilityMeters: patch.visibilityMeters ?? null,
        surfaceConditions: patch.surfaceConditions || null,
        conditionsUpdatedAt: changedAt,
      })
      .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
      .returning();
    if (trip && !tripChangeSnapshotsEqual(beforeConditions, tripConditionsSnapshot(trip))) {
      await recordTripChangeEvent(tx, {
        shopId,
        tripId,
        kind: "conditions",
        source: "crew",
        beforeValue: beforeConditions,
        afterValue: tripConditionsSnapshot(trip),
        actorPersonId: patch.changeActorPersonId,
        occurredAt: changedAt,
      });
    }
    return {
      trip: trip ?? null,
      holdStarted: patch.conditionsHold === true && !before.conditionsHold,
      holdEnded: patch.conditionsHold === false && before.conditionsHold,
    };
  });
}

/**
 * Call a departure off. Putting one back is `reinstateTrip`
 * (`trips-minimum.ts`), the one door that asks the yard first.
 */
export async function setTripStatus(
  // Also callable inside a transaction: callers that already take the trip row
  // lock must first hold the revision fence (the blow-out and one-trip cancel
  // do so), preserving dispatch's fence-before-row ordering.
  db: DbExecutor,
  {
    shopId,
    tripId,
    status,
    now = nowDate(),
    actorPersonId,
  }: {
    shopId: string;
    tripId: string;
    status: "cancelled";
    now?: Date;
    actorPersonId?: string | null;
  },
) {
  return db.transaction(async (tx) => {
    // This seam is also used directly with AppDb, so make the fence and status
    // update one transaction. Existing transactional callers acquire it before
    // their trip row lock; this nested transaction reuses that xact lock.
    await lockTripRevisionNotificationFence(tx, shopId, tripId, "revision-write");
    // Only a real call-off is news to the crew: a departure already cancelled
    // being cancelled again tells nobody twice.
    const [before] = await tx
      .select({ status: trips.status })
      .from(trips)
      .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
      .limit(1);
    const [trip] = await tx
      .update(tripsWithDeleted)
      // Stamped on the way into `cancelled`; `reinstateTrip` clears it.
      .set({
        status,
        cancelledAt: now,
        backOnUntoldAt: null,
        offlineMeetingGeneration: sql`case when ${tripsWithDeleted.status} is distinct from ${status} then ${nextOfflineGeneration(tripsWithDeleted.offlineMeetingGeneration)} else ${tripsWithDeleted.offlineMeetingGeneration} end`,
      })
      .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
      .returning();
    // A cancelled departure keeps its bookings, so the booking cascade never
    // frees the gear reserved against it — release the un-collected units here,
    // on the same executor (and so inside the blow-out's transaction when there
    // is one). Reinstating does not resurrect them: the units went back on the
    // wall, and prep re-assigns from what is actually free.
    if (trip) {
      await releaseUnclaimedGearReservationsForTrips(tx, { shopId, tripIds: [tripId] });
      // The crew hear it was called off (ADR 20261009-crew-hear-about-their-boats);
      // the caller tells them once this commits (`flushUrgentCrewNotices`).
      if (before?.status === "scheduled") {
        await recordCrewRunningChange(tx, {
          shopId,
          tripIds: [tripId],
          change: "called_off",
          actorPersonId: actorPersonId ?? null,
          now,
        });
      }
    }
    return trip ?? null;
  });
}
