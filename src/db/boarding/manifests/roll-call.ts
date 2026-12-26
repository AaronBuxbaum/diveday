import { and, eq, sql } from "drizzle-orm";
import { boardingCertificationSnapshot } from "@/db/boarding/boarding-certification-snapshot";
import { refuseReviewConfirmation } from "@/db/boarding/offline-review-refusals";
import { validateOfflineRollCallCapture } from "@/db/boarding/offline-roll-call-capture";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction } from "@/db/client";
import { asBoolean } from "@/db/platform/sql-values";
import { bookings, includingDeleted, trips, tripsWithDeleted } from "@/db/schema";
import { heldSeatCounts, seatNotCancelled, sellableCapacity } from "@/db/trips/trips-queries";
import { isTurnedAwaySeat, standingResultMeansSailed } from "@/lib/boarding/manifests";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { type ReadinessSnapshot, readinessSnapshotOf } from "@/lib/boarding/roll-call-readiness";
import { seatRefusal } from "@/lib/bookings/participant-types";
import { log } from "@/lib/platform/log";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate, nowMs } from "@/lib/time/clock";
import {
  type RecordRollCallOutcome,
  scheduledOrCountingHeads,
  standingDiverRollCall,
} from "./roll-call-gates";
import {
  boardsLiveAtDeparture,
  checkpointIsOnThisTrip,
  type RollCallMarkInput,
  type RollCallSide,
  type Tap,
  writeRollCallMark,
} from "./roll-call-write";

/**
 * **Whether this trip's roll call takes writes**, asked with the writers' own
 * predicate (`scheduledOrCountingHeads`) so the manifest never draws a control
 * the writer would refuse, nor hides one it would accept. False for a
 * trip that is not this shop's.
 */
export async function rollCallOpenOnTrip(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(eq(trips.id, tripId), eq(trips.shopId, shopId), scheduledOrCountingHeads(trips, tripId)),
    )
    .limit(1);
  return row !== undefined;
}

type SeatMarkInput = RollCallMarkInput & {
  bookingId: string;
  /** A named physical observation on an active seat; never grants eligibility. */
  physicalPresenceOnly?: boolean;
  /** Fresh server-issued context for an explicit live review confirmation. */
  reviewWitness?: string;
  reviewOriginalWitness?: string;
  reviewOriginalSnapshotId?: string;
  reviewOriginalMeetingDay?: number;
};
type SeatRefusal = "booking_unavailable" | "not_ready" | "boat_full";
type SeatSide = RollCallSide<SeatMarkInput, SeatRefusal>;

const reviewRequested = (input: SeatMarkInput) =>
  input.reviewWitness !== undefined ||
  input.reviewOriginalWitness !== undefined ||
  input.reviewOriginalSnapshotId !== undefined ||
  input.reviewOriginalMeetingDay !== undefined;

const seatSide: SeatSide = {
  kind: "seat",
  subjectOf: (input) => ({ bookingId: input.bookingId }),
  evidenceLock: (input) =>
    boardsLiveAtDeparture(input) || input.reviewWitness ? "boarding" : null,
  reviewsUnwitnessedReplay: true,
  lock: lockSeatForMark,
  review: {
    malformed: (input) =>
      reviewRequested(input) &&
      (input.source === "offline" || !input.reviewWitness || !input.clientEventId),
    refusedBefore: (input) =>
      reviewRequested(input) ? { ok: false, reason: "review_required", notApplied: true } : null,
    // Every non-conflict refusal is decided before the event insert. Under
    // the ID lock, commit the tombstone with that decision so a delayed
    // request cannot later turn the same confirmation into a live mark.
    settle: async (tx, input, outcome) => {
      if (
        outcome.ok ||
        !reviewRequested(input) ||
        !input.clientEventId ||
        outcome.reason === "client_event_conflict"
      )
        return outcome;
      await refuseReviewConfirmation(tx, input.shopId, input.clientEventId);
      return { ...outcome, notApplied: true };
    },
  },
};

export function recordRollCall(db: AppDb, input: SeatMarkInput): Promise<RecordRollCallOutcome> {
  return writeRollCallMark(db, input, seatSide);
}

async function lockSeatForMark(
  tx: AppTransaction,
  input: SeatMarkInput,
  tap: Tap,
): ReturnType<SeatSide["lock"]> {
  const { checkpoint, source, occurredAt } = tap;
  const seat = await lockSeat(tx, input);
  return async () => {
    if (seat?.departureId !== input.tripId) return { ok: false, reason: "booking_unavailable" };
    const [booking] = await seat.seatRows(
      tx
        .select({
          id: bookings.id,
          status: bookings.status,
          personId: bookings.personId,
          participantType: bookings.participantType,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
          turnedAwayAt: bookings.turnedAwayAt,
          plannedDives: tripsWithDeleted.plannedDives,
          shopId: tripsWithDeleted.shopId,
          boatId: tripsWithDeleted.boatId,
          capacity: tripsWithDeleted.capacity,
          diverCapacity: tripsWithDeleted.diverCapacity,
          offlineMeetingGeneration: tripsWithDeleted.offlineMeetingGeneration,
          offlineAssignmentGeneration: bookings.offlineAssignmentGeneration,
          takesMarks: sql`${scheduledOrCountingHeads(
            tripsWithDeleted,
            input.tripId,
            source === "offline" ? occurredAt : null,
          )} is true`.mapWith(asBoolean),
        })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, input.tripId),
            seatNotCancelled,
          ),
        )
        .limit(1),
      bookings,
    );
    if (!booking) return { ok: false, reason: "booking_unavailable" };
    const replayed = await tap.witnessedReplay(
      (stored) =>
        stored.offlineMeetingGeneration === booking.offlineMeetingGeneration &&
        stored.offlineAssignmentGeneration === booking.offlineAssignmentGeneration,
    );
    if (replayed) return replayed;
    if (!booking.takesMarks) return { ok: false, reason: "booking_unavailable" };
    const capture = await validateOfflineRollCallCapture(tx, input, checkpoint, booking);
    if (!capture.ok) return { ok: false, reason: "review_required" };
    // Released seats have their own durable boarding-observation workflow. This
    // exception must not reclaim one or change any commercial/desk state.
    if (
      input.physicalPresenceOnly &&
      (input.status !== "boarded" ||
        checkpoint !== "departure" ||
        !seatIsHeld(booking.status) ||
        isTurnedAwaySeat(booking))
    )
      return { ok: false, reason: "booking_unavailable" };
    if (!(await checkpointIsOnThisTrip(tx, input, checkpoint, booking.plannedDives)))
      return { ok: false, reason: "invalid_checkpoint" };

    const capturesCard = boardsLiveAtDeparture(input) && booking.identityUnconfirmedAt === null;
    let capturedAt: Date | null = null;
    return {
      subject: { subjectKind: "seat", bookingId: booking.id },
      witness: capture.witness,
      liveRecountVerified: capture.liveRecountVerified,
      physicalPresenceOnly: input.physicalPresenceOnly,
      meetingGeneration: booking.offlineMeetingGeneration,
      assignment: {
        offlineAssignmentGeneration:
          source === "live"
            ? booking.offlineAssignmentGeneration
            : (capture.witness?.assignmentGeneration ?? null),
      },
      standing: () =>
        standingDiverRollCall(tx, {
          shopId: input.shopId,
          tripId: input.tripId,
          bookingId: booking.id,
          checkpoint,
        }),
      beforeWrite: async () => {
        const gate = await readinessAtTheRail(tx, input, checkpoint, booking);
        if (!gate.ok) return gate;
        capturedAt = capturesCard ? nowDate() : null;
        return {
          ok: true,
          evidence: {
            offlineSnapshotSavedAt: source === "offline" ? input.offlineSnapshotSavedAt : null,
            readinessStatus: gate.snapshot?.status,
            readinessBlockers: gate.snapshot?.blockers,
            // Offline sync observes today, not the cards the device saw at the tap.
            certificationSnapshot: capturesCard
              ? boardingCertificationSnapshot(input.shopId, booking.personId)
              : null,
            certificationSnapshotStartedAt: capturedAt,
            certificationSnapshotCapturedAt: capturedAt,
          },
          releasedSeat:
            booking.status === "no_show" && standingResultMeansSailed(checkpoint, input.status)
              ? { bookingId: booking.id, personId: booking.personId }
              : null,
        };
      },
      afterWrite: async () => {
        if (!capturedAt) return null;
        // The statement can wait before it completes. A clock adjustment must not
        // make completion precede the start or reject an otherwise valid count.
        return {
          certificationSnapshotCapturedAt: new Date(Math.max(capturedAt.getTime(), nowMs())),
        };
      },
    };
  };
}

type SeatAtTheRail = Parameters<typeof isTurnedAwaySeat>[0] &
  Parameters<typeof sellableCapacity>[2] &
  Omit<Parameters<typeof seatRefusal>[1], "capacity"> & {
    id: string;
    participantType: Parameters<typeof seatRefusal>[0];
  };

/**
 * Readiness gates ordinary boarding at departure. An explicit physical-only
 * observation keeps the current blockers and grants no eligibility. An
 * after-dive checkpoint counts bodies: a diver whose card was pulled or payment
 * reversed mid-trip is still aboard, and refusing to record them present
 * would corrupt the one number that says nobody was left in the water.
 *
 * The same reading is what the event keeps: a `boarded` event
 * carries what readiness said at that moment, so a record can say "counted
 * aboard while blocked" after the card is later verified. Written, never
 * read to gate; every other status stores nothing.
 */
async function readinessAtTheRail(
  tx: AppTransaction,
  input: SeatMarkInput,
  checkpoint: Tap["checkpoint"],
  booking: SeatAtTheRail,
): Promise<
  | { ok: true; snapshot: ReadinessSnapshot | null }
  | { ok: false; reason: "not_ready" | "boat_full" }
> {
  let readinessSnapshot: ReadinessSnapshot | null = null;
  if (input.status === "boarded") {
    if (checkpoint === "departure") {
      const readiness = await getBookingReadiness(tx, input.shopId, booking.id);
      if (!readiness || (readiness.status !== "ready" && !input.physicalPresenceOnly)) {
        return { ok: false, reason: "not_ready" };
      }
      readinessSnapshot = readinessSnapshotOf(readiness);
      // A seat the desk turned away and then sold is not the crew's to take
      // back at the gangway: "Boat full. See the desk." (dde-3 #6). Counted
      // under the departure lock taken above, as `undoBookingNoShow` counts.
      // Only here: after a dive the body is on the boat, and the reclaim
      // stays unrefusable.
      if (isTurnedAwaySeat(booking)) {
        // Its own dock sighting, if the desk recorded one, is this seat.
        const held = await heldSeatCounts(tx, input.shopId, input.tripId, {
          exceptBookingId: booking.id,
        });
        const capacity = await sellableCapacity(tx, input.tripId, booking);
        if (seatRefusal(booking.participantType, { ...booking, capacity }, held)) {
          return { ok: false, reason: "boat_full" };
        }
      }
    } else {
      // The snapshot is a record, so a failed read costs the record and not
      // the count: a savepoint, so even a failed query leaves the transaction
      // usable for the insert below.
      try {
        const readiness = await tx.transaction((savepoint) =>
          getBookingReadiness(savepoint, input.shopId, booking.id),
        );
        readinessSnapshot = readinessSnapshotOf(
          mustExist(readiness, "the counted seat's readiness"),
        );
      } catch (error) {
        log("roll_call.readiness_snapshot_skipped", "error", {
          tripId: input.tripId,
          checkpoint,
          error: String(error),
        });
      }
    }
  }
  return { ok: true, snapshot: readinessSnapshot };
}
