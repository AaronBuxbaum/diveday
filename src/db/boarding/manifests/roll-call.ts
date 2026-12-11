import { and, eq, sql } from "drizzle-orm";
import { requireActiveStaffId } from "@/db/accounts/authz";
import {
  boardingCertificationSnapshot,
  lockBoardingCertificationEvidence,
} from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import {
  answeringReplayAsDuplicate,
  replayVerdict,
  type StoredOfflineEvent,
} from "@/db/boarding/offline-replay";
import {
  lockReviewConfirmation,
  refuseReviewConfirmation,
} from "@/db/boarding/offline-review-refusals";
import { validateOfflineRollCallCapture } from "@/db/boarding/offline-roll-call-capture";
import { getBookingReadiness } from "@/db/boarding/readiness";
import {
  causalMeetingDay,
  causalRetractionTarget,
  prepareCausalRollCall,
  refreshCausalRollCall,
} from "@/db/boarding/roll-call-causal-store";
import { markKindIs, markSubjectId } from "@/db/boarding/roll-call-subject";
import { lockSeatDeparture } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { captureDepartureBoatSafety } from "@/db/safety/boat-safety";
import {
  bookings,
  includingDeleted,
  rollCallEventsBothSubjects,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { heldSeatCounts, seatNotCancelled, sellableCapacity } from "@/db/trips/trips-queries";
import {
  isRollCallCheckpoint,
  isTurnedAwaySeat,
  RETRACTION_SUPERSEDED,
  type RollCallCheckpoint,
  standingResultMeansSailed,
} from "@/lib/boarding/manifests";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { offlineEventInstant } from "@/lib/boarding/offline-events";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import type { RollCallEventStatus, RollCallSubjectKind } from "@/lib/boarding/roll-call";
import { type RollCallIntent, rollCallIntentKey } from "@/lib/boarding/roll-call-causality";
import { type ReadinessSnapshot, readinessSnapshotOf } from "@/lib/boarding/roll-call-readiness";
import { seatRefusal } from "@/lib/bookings/participant-types";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { logOfflineRetractionSignals } from "./build";
import {
  acceptedRollCallNote,
  gateOfflineRollCallNote,
  pauseRecapOnMissingAfterDive,
  type RecordRollCallOutcome,
  reclaimReleasedSeat,
  scheduledOrCountingHeads,
  standingDiverRollCall,
} from "./roll-call-gates";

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

/**
 * The roll-call event this shop already holds under a device's
 * `clientEventId`, with the subject it is about, or undefined. The offline
 * replay check (`replayVerdict`): asked before any work and again under the
 * writer's lock (`recordRollCall`, `recordCrewRollCall`).
 *
 * Seat and crew marks share one id namespace, so the subject names its kind:
 * a crew replay under an id a seat mark already holds is a conflict, never a
 * duplicate that would let the device mark a crew tap applied when nothing
 * about that crew member was written.
 */
export async function storedRollCallEvent(
  tx: DbExecutor,
  shopId: string,
  clientEventId: string,
): Promise<
  | (StoredOfflineEvent & {
      witnessBound: boolean;
      offlineMeetingGeneration: number | null;
      offlineAssignmentGeneration: number | null;
      offlineCrewAssignmentId: string | null;
    })
  | undefined
> {
  const [existing] = await tx
    .select({
      id: rollCallEventsBothSubjects.id,
      tripId: rollCallEventsBothSubjects.tripId,
      subjectKind: rollCallEventsBothSubjects.subjectKind,
      bookingId: rollCallEventsBothSubjects.bookingId,
      crewPersonId: rollCallEventsBothSubjects.crewPersonId,
      checkpoint: rollCallEventsBothSubjects.checkpoint,
      status: sql<RollCallEventStatus>`coalesce(${rollCallEventsBothSubjects.statementStatus}, ${rollCallEventsBothSubjects.status})`,
      observedEvidenceIds: rollCallEventsBothSubjects.observedEvidenceIds,
      reconcilesEvidence: rollCallEventsBothSubjects.reconcilesEvidence,
      captureContext: rollCallEventsBothSubjects.captureContext,
      retractsEventId: rollCallEventsBothSubjects.retractsEventId,
      source: rollCallEventsBothSubjects.source,
      offlineMeetingGeneration: rollCallEventsBothSubjects.offlineMeetingGeneration,
      offlineAssignmentGeneration: rollCallEventsBothSubjects.offlineAssignmentGeneration,
      offlineCrewAssignmentId: rollCallEventsBothSubjects.offlineCrewAssignmentId,
    })
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        eq(rollCallEventsBothSubjects.shopId, shopId),
        eq(rollCallEventsBothSubjects.clientEventId, clientEventId),
      ),
    )
    .limit(1);
  if (!existing) return undefined;
  let captured = existing.captureContext;
  if (captured === null && existing.source === "offline" && existing.retractsEventId) {
    // Retained queues named client IDs. The validated exact FK can recover
    // that relation, never a meeting day or observation from a clock.
    const [target] = await tx
      .select({ clientEventId: rollCallEventsBothSubjects.clientEventId })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.id, existing.retractsEventId),
          eq(rollCallEventsBothSubjects.shopId, shopId),
          eq(rollCallEventsBothSubjects.tripId, existing.tripId),
          eq(rollCallEventsBothSubjects.checkpoint, existing.checkpoint),
          existing.subjectKind === "seat"
            ? and(
                markKindIs(rollCallEventsBothSubjects, "seat"),
                eq(rollCallEventsBothSubjects.bookingId, existing.bookingId as string),
              )
            : and(
                markKindIs(rollCallEventsBothSubjects, "crew"),
                eq(rollCallEventsBothSubjects.crewPersonId, existing.crewPersonId as string),
              ),
        ),
      )
      .limit(1);
    captured = { retractsClientEventId: target?.clientEventId ?? undefined };
  }
  return {
    id: existing.id,
    offlineMeetingGeneration: existing.offlineMeetingGeneration,
    offlineAssignmentGeneration: existing.offlineAssignmentGeneration,
    offlineCrewAssignmentId: existing.offlineCrewAssignmentId,
    witnessBound:
      existing.offlineMeetingGeneration !== null && existing.offlineAssignmentGeneration !== null,
    subject: rollCallReplaySubject(existing.subjectKind, existing.tripId, markSubjectId(existing), {
      ...existing,
      meetingDay: captured?.meetingDay,
      retractsEventId: captured?.retractsEventId,
      retractsClientEventId: captured?.retractsClientEventId,
      physicalPresenceOnly: captured?.physicalPresenceOnly,
    }),
  };
}

/** The replay subject both a stored row and an incoming event are compared by. */
export function rollCallReplaySubject(
  kind: RollCallSubjectKind,
  tripId: string,
  subjectId: string,
  event: RollCallIntent,
) {
  return `${kind}:${tripId}/${subjectId}/${rollCallIntentKey(event)}`;
}

/** Use the device instant only for offline observations, bounded by receipt time. */
export function recordedRollCallInstant(
  input: { source?: "live" | "offline"; occurredAt?: Date },
  now: Date,
): Date {
  return input.source === "offline"
    ? offlineEventInstant(input.occurredAt, now)
    : (input.occurredAt ?? now);
}

export async function recordRollCall(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    bookingId: string;
    recordedByPersonId: string;
    status: RollCallEventStatus;
    /** A named physical observation on an active seat; never grants eligibility. */
    physicalPresenceOnly?: boolean;
    checkpoint?: RollCallCheckpoint;
    source?: "live" | "offline";
    clientEventId?: string;
    observedEvidenceIds?: string[];
    reconcilesEvidence?: boolean;
    meetingDay?: number;
    /** The `clientEventId` an offline `cleared` undoes — see {@link causalRetractionTarget}. */
    retractsClientEventId?: string;
    /** The stored event id a live `cleared` undoes — see {@link causalRetractionTarget}. */
    retractsEventId?: string;
    offlineSnapshotSavedAt?: Date;
    offlineSnapshotId?: string;
    offlineErasureEpochToken?: string;
    rollCallWitness?: string;
    liveRecountProof?: { snapshotId: string; witness: string; meetingDay: number };
    /** Fresh server-issued context for an explicit live review confirmation. */
    reviewWitness?: string;
    reviewOriginalWitness?: string;
    reviewOriginalSnapshotId?: string;
    reviewOriginalMeetingDay?: number;
    /**
     * What the crew observed about a person who is unaccounted for. Kept only
     * at an after-dive checkpoint (`rollCallNoteAllowed`) — a note posted at
     * departure is dropped rather than written, so the append-only trail takes
     * no free text a surface never offered.
     */
    note?: string | null;
    occurredAt?: Date;
  },
): Promise<RecordRollCallOutcome> {
  if (input.liveRecountProof && input.meetingDay === undefined)
    input = { ...input, meetingDay: input.liveRecountProof.meetingDay };
  // One instant for the event and the boat snapshot it keeps. An
  // offline tap is never dated after its own sync (`offlineEventInstant`).
  const now = nowDate();
  const occurredAt = recordedRollCallInstant(input, now);
  const reviewRequested =
    input.reviewWitness !== undefined ||
    input.reviewOriginalWitness !== undefined ||
    input.reviewOriginalSnapshotId !== undefined ||
    input.reviewOriginalMeetingDay !== undefined;
  const outcome = await answeringReplayAsDuplicate(
    () =>
      db.transaction(async (tx) => {
        if (
          input.clientEventId &&
          !(await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId))
        )
          return { ok: false as const, reason: "staff_not_found" as const };
        if (
          input.clientEventId &&
          (await lockReviewConfirmation(tx, input.shopId, input.clientEventId))
        )
          return reviewRequested
            ? { ok: false as const, reason: "review_required" as const, notApplied: true as const }
            : { ok: false as const, reason: "client_event_conflict" as const };
        const result = await writeRollCall(tx, input, occurredAt);
        // Every non-conflict refusal is decided before the event insert. Under
        // the ID lock, commit the tombstone with that decision so a delayed
        // request cannot later turn the same confirmation into a live mark.
        if (
          reviewRequested &&
          input.clientEventId &&
          !result.ok &&
          result.reason !== "staff_not_found" &&
          result.reason !== "client_event_conflict"
        ) {
          await refuseReviewConfirmation(tx, input.shopId, input.clientEventId);
          return { ...result, notApplied: true as const };
        }
        return result;
      }),
    {
      indexName: "roll_call_events_shop_client_event_unique",
      clientEventId: input.clientEventId,
      source: input.clientEventId ? "offline" : input.source,
      subject: rollCallReplaySubject("seat", input.tripId, input.bookingId, input),
      stored: (clientEventId) => storedRollCallEvent(db, input.shopId, clientEventId),
    },
  );
  // A duplicate offline-sync replay changed nothing, so it raises no signal —
  // every genuine write does, live or offline-applied alike (both funnel
  // through this one function; see ADR 20260726-manifest-push-refresh).
  if (outcome.ok && !outcome.duplicate) {
    await publishManifestEvent(db, input.shopId, input.tripId);
    // The boat's papers and kit as the boat leaves, for the departure
    // log once the live section is gone. After the commit, and never throws.
    if ((input.checkpoint ?? "departure") === "departure") {
      // As of the tap, not the sync: an offline count made before sailing keeps the boat.
      await captureDepartureBoatSafety(db, input.shopId, input.tripId, occurredAt);
    }
  }
  logOfflineRetractionSignals(input, outcome);
  return outcome;
}

/** `recordRollCall`'s one transaction. */
async function writeRollCall(
  tx: AppTransaction,
  input: Parameters<typeof recordRollCall>[1],
  occurredAt: Date,
): Promise<RecordRollCallOutcome> {
  const checkpoint = input.checkpoint ?? "departure";
  const source = input.source ?? "live";
  const offlineAt = source === "offline" ? occurredAt : null;
  // This checks the event author; crew and divers remain historical subjects of the manifest.
  const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
  if (!staffId) return { ok: false, reason: "staff_not_found" };
  const reviewRequested =
    input.reviewWitness !== undefined ||
    input.reviewOriginalWitness !== undefined ||
    input.reviewOriginalSnapshotId !== undefined ||
    input.reviewOriginalMeetingDay !== undefined;
  if (reviewRequested && (source !== "live" || !input.reviewWitness || !input.clientEventId))
    return { ok: false, reason: "review_required" };
  const captureCards =
    source === "live" && checkpoint === "departure" && input.status === "boarded";
  const mayWriteNote = Boolean(input.note?.trim());
  if (captureCards || mayWriteNote || input.reviewWitness) {
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
  }

  const noteGate = await gateOfflineRollCallNote(tx, {
    source,
    note: input.note,
    shopId: input.shopId,
    tripId: input.tripId,
    subject: { bookingId: input.bookingId },
    snapshotId: input.offlineSnapshotId,
    token: input.offlineErasureEpochToken,
    mayWriteNote,
  });
  const noteInput = noteGate.note;
  const noteDisposition = noteGate.noteDisposition;
  const refuse = (reason: Extract<RecordRollCallOutcome, { ok: false }>["reason"]) => ({
    ok: false as const,
    reason,
    ...(noteDisposition ? { noteDisposition } : {}),
  });

  if (input.clientEventId) {
    const stored = await storedRollCallEvent(tx, input.shopId, input.clientEventId);
    const replayed = replayVerdict(
      stored,
      rollCallReplaySubject("seat", input.tripId, input.bookingId, input),
      "roll_call_events",
    );
    if (
      source === "offline" &&
      replayed?.ok &&
      offlineRollCallWitnessEnabled() &&
      !stored?.witnessBound
    )
      return refuse("review_required");
    if (replayed && !(source === "offline" && replayed.ok && offlineRollCallWitnessEnabled()))
      return noteDisposition ? { ...replayed, noteDisposition } : replayed;
  }

  // The departure, then the seat — the one order every seat writer takes
  //, so neither this nor the desk ends up
  // holding what the other is waiting for. The booking row `FOR UPDATE` is
  // the one object the desk and the rail share, and until this lock existed
  // they did not share it: the counter took it `FOR UPDATE` while this read
  // was plain, so "the diver is aboard" and "the diver never came" were
  // decided against the same pre-state, and the boat could sail carrying a
  // body whose seat the shop had put back on sale. Raced for real in
  // `roll-call.postgres.test.ts`, which is red the moment this is removed,
  // and `seat-lock-order.postgres.test.ts`, red on the old booking-first order.
  const lockedTripId = await lockSeatDeparture(tx, input.shopId, input.bookingId);
  // **Asked again, under the lock** (`checkInBooking` does the same). A
  // device that gave up on a slow sync resends the same id while the request
  // it abandoned may still be running here, holding this lock. The question
  // above was answered before that request committed; asked now, it sees the
  // commit. Without this the replay of a `cleared` reads its own first copy
  // as the newest row and is refused as `retraction_superseded`, and a
  // replayed mark reaches the insert and fails on the unique index.
  if (input.clientEventId) {
    const stored = await storedRollCallEvent(tx, input.shopId, input.clientEventId);
    const replayed = replayVerdict(
      stored,
      rollCallReplaySubject("seat", input.tripId, input.bookingId, input),
      "roll_call_events",
    );
    if (
      source === "offline" &&
      replayed?.ok &&
      offlineRollCallWitnessEnabled() &&
      !stored?.witnessBound
    )
      return refuse("review_required");
    if (replayed && !(source === "offline" && replayed.ok && offlineRollCallWitnessEnabled()))
      return noteDisposition ? { ...replayed, noteDisposition } : replayed;
  }
  if (lockedTripId !== input.tripId) return refuse("booking_unavailable");
  const [booking] = await tx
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
    })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        seatNotCancelled,
        scheduledOrCountingHeads(tripsWithDeleted, input.tripId, offlineAt),
      ),
    )
    .limit(1)
    .for("update", { of: bookings });
  if (!booking) return refuse("booking_unavailable");
  if (source === "offline" && input.clientEventId && offlineRollCallWitnessEnabled()) {
    const stored = await storedRollCallEvent(tx, input.shopId, input.clientEventId);
    const replayed = replayVerdict(
      stored,
      rollCallReplaySubject("seat", input.tripId, input.bookingId, input),
      "roll_call_events",
    );
    if (replayed?.ok) {
      if (
        !stored?.witnessBound ||
        stored.offlineMeetingGeneration !== booking.offlineMeetingGeneration ||
        stored.offlineAssignmentGeneration !== booking.offlineAssignmentGeneration
      )
        return refuse("review_required");
      return noteDisposition ? { ...replayed, noteDisposition } : replayed;
    }
  }
  const capture = await validateOfflineRollCallCapture(tx, input, checkpoint, booking);
  if (!capture.ok) return refuse("review_required");
  const verifiedWitness = capture.witness;
  // Released seats have their own durable boarding-observation workflow. This
  // exception must not reclaim one or change any commercial/desk state.
  if (
    input.physicalPresenceOnly &&
    (input.status !== "boarded" ||
      checkpoint !== "departure" ||
      !seatIsHeld(booking.status) ||
      isTurnedAwaySeat(booking))
  ) {
    return refuse("booking_unavailable");
  }
  if (!isRollCallCheckpoint(checkpoint, booking.plannedDives)) {
    return refuse("invalid_checkpoint");
  }
  if (
    input.meetingDay !== undefined &&
    (input.meetingDay < 0 ||
      (await causalMeetingDay(tx, input.tripId, input.meetingDay)) !== input.meetingDay)
  ) {
    return refuse("invalid_checkpoint");
  }

  /** The event a `cleared` takes back, once proved standing (`retracts_event_id`). */
  let retractsEventId: string | undefined;
  // A device may change its clock after saving, including an older queue
  // without observed context. Clocks cannot invalidate its evidence; the
  // snapshot/erasure/readiness checks below remain independent gates.
  if (source === "offline" && (!input.clientEventId || !input.offlineSnapshotSavedAt)) {
    return refuse("snapshot_invalid");
  }

  if (
    input.status === "cleared" &&
    checkpoint !== "departure" &&
    input.observedEvidenceIds === undefined &&
    !input.retractsEventId &&
    !input.retractsClientEventId
  ) {
    return refuse(RETRACTION_SUPERSEDED);
  }

  if (
    input.status === "cleared" &&
    (input.observedEvidenceIds !== undefined ||
      !!input.retractsEventId ||
      !!input.retractsClientEventId) &&
    !input.reconcilesEvidence
  ) {
    retractsEventId = await causalRetractionTarget(
      tx,
      { shopId: input.shopId, tripId: input.tripId, bookingId: input.bookingId, checkpoint },
      input,
    );
    if (!retractsEventId) return refuse(RETRACTION_SUPERSEDED);
  }

  // Readiness gates ordinary boarding at departure. An explicit physical-only
  // observation keeps the current blockers and grants no eligibility. An
  // after-dive checkpoint counts bodies: a diver whose card was pulled or payment
  // reversed mid-trip is still aboard, and refusing to record them present
  // would corrupt the one number that says nobody was left in the water.
  //
  // The same reading is what the event keeps: a `boarded` event
  // carries what readiness said at that moment, so a record can say "counted
  // aboard while blocked" after the card is later verified. Written, never
  // read to gate; every other status stores nothing.
  let readinessSnapshot: ReadinessSnapshot | null = null;
  if (input.status === "boarded") {
    if (checkpoint === "departure") {
      const readiness = await getBookingReadiness(tx, input.shopId, booking.id);
      if (!readiness || (readiness.status !== "ready" && !input.physicalPresenceOnly)) {
        return refuse("not_ready");
      }
      readinessSnapshot = readinessSnapshotOf(readiness);
      // A seat the desk turned away and then sold is not the crew's to take
      // back at the gangway: "Boat full. See the desk." (dde-3 #6). Counted
      // under the departure lock taken above, as `undoBookingNoShow` counts.
      // Only here: after a dive the body is on the boat, and the reclaim
      // below stays unrefusable.
      if (isTurnedAwaySeat(booking)) {
        // Its own dock sighting, if the desk recorded one, is this seat.
        const held = await heldSeatCounts(tx, input.shopId, input.tripId, {
          exceptBookingId: booking.id,
        });
        const capacity = await sellableCapacity(tx, booking);
        if (seatRefusal(booking.participantType, { ...booking, capacity }, held)) {
          return refuse("boat_full");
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
        readinessSnapshot = readiness ? readinessSnapshotOf(readiness) : null;
      } catch (error) {
        log("roll_call.readiness_snapshot_skipped", "error", {
          tripId: input.tripId,
          checkpoint,
          error: error instanceof Error ? error.message : "unknown",
        });
      }
    }
  }

  const capturesCard = captureCards && booking.identityUnconfirmedAt === null;
  const capturedAt = capturesCard ? nowDate() : null;
  const projection = await prepareCausalRollCall(
    tx,
    { shopId: input.shopId, tripId: input.tripId, bookingId: input.bookingId, checkpoint },
    { ...input, retractsEventId },
  );
  const [event] = await tx
    .insert(rollCallEventsBothSubjects)
    .values({
      shopId: input.shopId,
      tripId: input.tripId,
      subjectKind: "seat",
      bookingId: booking.id,
      recordedByPersonId: staffId,
      ...projection,
      checkpoint,
      source,
      clientEventId: input.clientEventId ?? null,
      statementStatus: input.status,
      offlineMeetingGeneration:
        source === "live"
          ? booking.offlineMeetingGeneration
          : (verifiedWitness?.meetingGeneration ?? null),
      offlineAssignmentGeneration:
        source === "live"
          ? booking.offlineAssignmentGeneration
          : (verifiedWitness?.assignmentGeneration ?? null),
      captureContext: {
        ...rawRollCallCapture(input),
        ...(source === "live" && capture.liveRecountVerified ? { liveRecountVerified: true } : {}),
        ...(source === "offline" && verifiedWitness && input.offlineSnapshotId
          ? {
              offlineSnapshotId: input.offlineSnapshotId,
              offlineWitnessFrontier: verifiedWitness.frontier,
            }
          : {}),
        // Personal blocker reasons live only in readinessBlockers, whose
        // erasure sweep removes them. Capture context keeps retry intent.
        ...(input.physicalPresenceOnly ? { physicalPresenceOnly: true } : {}),
      },
      observedEvidenceIds: input.observedEvidenceIds ?? null,
      reconcilesEvidence: input.reconcilesEvidence ?? false,
      retractsEventId: retractsEventId ?? null,
      offlineSnapshotSavedAt: source === "offline" ? input.offlineSnapshotSavedAt : null,
      note: await acceptedRollCallNote(noteInput, checkpoint, input.status, () =>
        standingDiverRollCall(tx, {
          shopId: input.shopId,
          tripId: input.tripId,
          bookingId: booking.id,
          checkpoint,
        }),
      ),
      readinessStatus: readinessSnapshot?.status ?? null,
      readinessBlockers: readinessSnapshot?.blockers ?? null,
      // Offline sync observes today, not the cards the device saw at the tap.
      certificationSnapshot: capturesCard
        ? boardingCertificationSnapshot(input.shopId, booking.personId)
        : null,
      certificationSnapshotStartedAt: capturedAt,
      certificationSnapshotCapturedAt: capturedAt,
      occurredAt,
    })
    .returning({ id: rollCallEventsBothSubjects.id });
  if (!event) throw new Error("recordRollCall: insert returned no row");
  await refreshCausalRollCall(tx, {
    shopId: input.shopId,
    tripId: input.tripId,
    bookingId: input.bookingId,
    checkpoint,
  });
  if (capturesCard && capturedAt) {
    // The statement can wait before it completes. A clock adjustment must not
    // make completion precede the start or reject an otherwise valid count.
    const finishedAt = nowDate();
    await tx
      .update(rollCallEventsBothSubjects)
      .set({ certificationSnapshotCapturedAt: finishedAt < capturedAt ? capturedAt : finishedAt })
      .where(
        and(
          eq(rollCallEventsBothSubjects.id, event.id),
          eq(rollCallEventsBothSubjects.shopId, input.shopId),
          markKindIs(rollCallEventsBothSubjects, "seat"),
        ),
      );
  }
  await pauseRecapOnMissingAfterDive(tx, { ...input, checkpoint });
  // The rail has contradicted the desk. Nothing above refused it and nothing
  // here does either (the docblock says why); what happens instead is that
  // the seat the counter released comes back with the body the crew are
  // standing in front of — or looking for.
  //
  // **Both statements that mean the diver sailed, not the boarding alone.**
  // `noShowGate` refuses the desk when the crew get there first; this is the
  // same ordering when they get there second, and for one slice it covered
  // only half of it. A crew member tapping "not back aboard" after a dive on
  // a seat the desk had already released left a `no_show` standing over a
  // diver in the water: the seat had stopped being held at the desk's
  // tap, the counter had already offered it to the wait list, and the
  // glossary's promise that the mark "cannot co-exist with a boarding at any
  // checkpoint" was false in exactly the ordering the offline manifest makes
  // ordinary — after-dive marks are made with no signal and arrive hours
  // later.
  if (booking.status === "no_show" && standingResultMeansSailed(checkpoint, input.status)) {
    await reclaimReleasedSeat(tx, {
      shopId: input.shopId,
      tripId: input.tripId,
      bookingId: booking.id,
      personId: booking.personId,
      recordedByPersonId: staffId,
      occurredAt,
      // Two facts, two trail lines: "the boat carried somebody the desk had
      // written off" and "the desk wrote off somebody the crew then reported
      // missing" are what an owner reconciling the departure needs told
      // apart, and the second is the one that matters at 18:00.
      missingAfterDive: input.status === "not_boarded",
    });
  }
  return { ok: true, eventId: event.id, ...(noteDisposition ? { noteDisposition } : {}) };
}

export function rawRollCallCapture(input: {
  occurredAt?: Date;
  meetingDay?: number;
  retractsEventId?: string;
  retractsClientEventId?: string;
}) {
  return {
    occurredAt: input.occurredAt?.toISOString(),
    meetingDay: input.meetingDay,
    retractsEventId: input.retractsEventId,
    retractsClientEventId: input.retractsClientEventId,
  };
}
