import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  liveCrewCaptureValid,
  offlineCrewFrontierValid,
  offlineCrewWitness,
} from "@/db/boarding/offline-crew-roll-call-capture";
import type { CLIENT_EVENT_CONFLICT } from "@/db/boarding/offline-replay";
import { crewSubject } from "@/db/boarding/roll-call-subject";
import { lockDeparture } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { crewCredentialSnapshot } from "@/db/crew-and-boats/crew-credential-snapshot";
import {
  bookings,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { invalidateTrainingPlansForCrewChange } from "@/db/training/training-plan-crew";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { type RETRACTION_SUPERSEDED, standingResultMeansSailed } from "@/lib/boarding/manifests";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import { nowDate } from "@/lib/time/clock";
import { isOnTripCrew } from "./crew";
import { scheduledOrCountingHeads, standingCrewRollCall } from "./roll-call-gates";
import {
  checkpointIsOnThisTrip,
  type RollCallMarkInput,
  type RollCallSide,
  type Tap,
  writeRollCallMark,
} from "./roll-call-write";

export type RecordCrewRollCallOutcome =
  | {
      ok: true;
      eventId: string;
      duplicate?: boolean;
      noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
    }
  | {
      ok: false;
      noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
      reason:
        | "trip_unavailable"
        | "staff_not_found"
        | "crew_not_assigned"
        | "invalid_checkpoint"
        | "newer_event_exists"
        | "review_required"
        /**
         * The statement being retracted no longer stands — see
         * {@link causalRetractionTarget}. Spelled through
         * {@link RETRACTION_SUPERSEDED} at the two `return`s, because the
         * device reads this exact code back and reads a row down to awaiting
         * on it (`explicitResultAt`, src/lib/boarding/offline-manifests.ts).
         */
        | typeof RETRACTION_SUPERSEDED
        | typeof CLIENT_EVENT_CONFLICT
        | "snapshot_invalid";
    };

/** Resolve an assigned crew subject inside the writer's trip transaction. */
async function currentRollCallCrew(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  personId: string,
) {
  const [assigned] = await tx
    .select({
      personId: tripAssignments.personId,
      incarnation: tripAssignments.offlineIncarnation,
      anonymizedAt: peopleWithRemoved.anonymizedAt,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .leftJoin(
      personRoles,
      and(
        eq(personRoles.personId, peopleWithRemoved.id),
        inArray(personRoles.role, [...STAFF_ROLES]),
      ),
    )
    .where(
      and(
        eq(tripAssignments.tripId, tripId),
        eq(tripAssignments.personId, personId),
        eq(trips.shopId, shopId),
        eq(peopleWithRemoved.shopId, shopId),
        isOnTripCrew(tx, shopId, tripId),
      ),
    )
    .limit(1);
  return assigned;
}

export type CrewRollCallInput = RollCallMarkInput & { personId: string };
type CrewSide = RollCallSide<CrewRollCallInput, "trip_unavailable" | "crew_not_assigned">;

const leftAshore = (input: RollCallMarkInput) =>
  (input.checkpoint ?? "departure") === "departure" && input.status === "not_boarded";
const boardsLiveAtDeparture = (input: RollCallMarkInput) =>
  (input.source ?? "live") === "live" &&
  (input.checkpoint ?? "departure") === "departure" &&
  input.status === "boarded";

const crewSide: CrewSide = {
  kind: "crew",
  subjectOf: (input) => ({ personId: input.personId }),
  // Crew left ashore rewrite the training plans they were named on.
  evidenceLock: (input) =>
    leftAshore(input) ? "rewrite" : boardsLiveAtDeparture(input) ? "boarding" : null,
  reviewsUnwitnessedReplay: false,
  lock: lockTripForCrewMark,
};

/**
 * Record one **assigned crew member's** result at one checkpoint, through the
 * write a diver's mark takes (`writeRollCallMark`).
 *
 * The subject must be on *this* trip's crew list, proven inside the
 * transaction through `trips` — `trip_assignments` carries no `shop_id` of its
 * own (CR-007), so a bare trip UUID plus a personId from any shop would
 * otherwise be enough to write a head-count row against someone else's boat.
 * Being staff in the shop is not sufficient: a person nobody rostered is not a
 * subject, because the checkpoint's rule is about the crew this trip *has*.
 *
 * No readiness gate: crew hold no booking and therefore no readiness. What
 * gates a diver at departure — waiver, payment, certification — is not a
 * question anyone asks of the divemaster.
 *
 * Crew hold no booking *as crew*, but a staffer on a shop where staff dive too
 * can hold a seat on the trip they are rostered to. A result here that means
 * they sailed takes back a seat the counter released, exactly as the diver
 * path does (`reclaimReleasedSeat`) — the rail never refuses; it overrules,
 * whichever half of the head count is speaking.
 */
export function recordCrewRollCall(
  db: AppDb,
  input: CrewRollCallInput,
): Promise<RecordCrewRollCallOutcome> {
  return writeRollCallMark(db, input, crewSide);
}

async function lockTripForCrewMark(
  tx: AppTransaction,
  input: CrewRollCallInput,
  tap: Tap,
): ReturnType<CrewSide["lock"]> {
  const departure = await lockDeparture(
    tx,
    tx
      .select({
        id: tripsWithDeleted.id,
        plannedDives: tripsWithDeleted.plannedDives,
        offlineMeetingGeneration: tripsWithDeleted.offlineMeetingGeneration,
      })
      .from(tripsWithDeleted)
      .where(
        and(
          isNull(tripsWithDeleted.deletedAt),
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          scheduledOrCountingHeads(
            tripsWithDeleted,
            input.tripId,
            tap.source === "offline" ? tap.occurredAt : null,
          ),
        ),
      )
      .limit(1),
  );
  return async () => {
    const [trip] = departure.rows;
    if (!trip) return { ok: false, reason: "trip_unavailable" };
    if (!(await checkpointIsOnThisTrip(tx, input, tap.checkpoint, trip.plannedDives)))
      return { ok: false, reason: "invalid_checkpoint" };
    const assigned = await currentRollCallCrew(tx, input.shopId, input.tripId, input.personId);
    if (!assigned) return { ok: false, reason: "crew_not_assigned" };
    const capture = await crewCapture(tx, input, tap, {
      meetingGeneration: trip.offlineMeetingGeneration,
      incarnation: assigned.incarnation,
    });
    if (!capture.ok || "eventId" in capture) return capture;

    let capturedAt: Date | null = null;
    return {
      ok: true,
      subject: crewSubject(assigned.personId),
      witness: capture.witness,
      liveRecountVerified: Boolean(input.liveRecountProof) && offlineRollCallWitnessEnabled(),
      meetingGeneration: trip.offlineMeetingGeneration,
      assignment: {
        offlineCrewAssignmentId:
          tap.source === "live" || capture.witness ? assigned.incarnation : null,
      },
      standing: () =>
        standingCrewRollCall(tx, {
          shopId: input.shopId,
          tripId: input.tripId,
          personId: input.personId,
          checkpoint: tap.checkpoint,
        }),
      beforeWrite: async () => {
        // A staffer's own seat is the one that fails readiness, so the crew
        // list is often the only place a boarding for them can be written.
        const seat = standingResultMeansSailed(tap.checkpoint, input.status)
          ? ((
              await departure.seatRows(
                tx
                  .select({ id: bookings.id, status: bookings.status })
                  .from(bookings)
                  .where(
                    and(
                      eq(bookings.shopId, input.shopId),
                      eq(bookings.tripId, input.tripId),
                      eq(bookings.personId, assigned.personId),
                      seatNotCancelled,
                    ),
                  )
                  .limit(1),
              )
            )[0] ?? null)
          : null;

        const captures = boardsLiveAtDeparture(input) && assigned.anonymizedAt === null;
        capturedAt = captures ? nowDate() : null;
        return {
          ok: true,
          // No `offlineSnapshotSavedAt`: a seat row keeps it as evidence of
          // which snapshot supplied the *readiness* it boarded on, and a crew
          // member has no readiness to evidence
          // (`roll_call_events_offline_snapshot_seat_only`).
          evidence: {
            credentialSnapshot: captures
              ? crewCredentialSnapshot(input.shopId, assigned.personId)
              : null,
            credentialSnapshotStartedAt: capturedAt,
            credentialSnapshotCapturedAt: capturedAt,
          },
          releasedSeat:
            seat?.status === "no_show" ? { bookingId: seat.id, personId: assigned.personId } : null,
        };
      },
      afterWrite: async () => {
        if (leftAshore(input))
          await invalidateTrainingPlansForCrewChange(tx, input.shopId, input.tripId, [
            assigned.personId,
          ]);
        if (!capturedAt) return null;
        const finishedAt = nowDate();
        return finishedAt < capturedAt
          ? {
              credentialSnapshot: null,
              credentialSnapshotStartedAt: null,
              credentialSnapshotCapturedAt: null,
            }
          : { credentialSnapshotCapturedAt: finishedAt };
      },
    };
  };
}

/** The proof this tap carried, checked against the crew list and marks under the trip lock. */
async function crewCapture(
  tx: AppTransaction,
  input: CrewRollCallInput,
  tap: Tap,
  current: { meetingGeneration: number; incarnation: string },
) {
  const review = { ok: false as const, reason: "review_required" as const };
  const context = {
    shopId: input.shopId,
    tripId: input.tripId,
    personId: input.personId,
    checkpoint: tap.checkpoint,
    ...current,
  };
  if (tap.source === "live") {
    return (await liveCrewCaptureValid(tx, context, input.liveRecountProof, input.meetingDay))
      ? { ok: true as const, witness: null }
      : review;
  }
  if (!offlineRollCallWitnessEnabled()) return { ok: true as const, witness: null };
  if (!input.offlineSnapshotId || input.meetingDay === undefined || !input.rollCallWitness)
    return review;
  const signed = { snapshotId: input.offlineSnapshotId, meetingDay: input.meetingDay };
  const witness = offlineCrewWitness(context, { ...signed, witness: input.rollCallWitness });
  if (!witness) return review;
  const replayed = await tap.witnessedReplay(
    (stored) =>
      stored.offlineMeetingGeneration === current.meetingGeneration &&
      stored.offlineCrewAssignmentId === current.incarnation,
  );
  if (replayed) return replayed;
  const frontierStands = await offlineCrewFrontierValid(tx, {
    ...context,
    ...signed,
    captured: witness.frontier,
    observed: input.observedEvidenceIds ?? [],
  });
  return frontierStands ? { ok: true as const, witness } : review;
}
