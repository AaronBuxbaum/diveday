import { and, eq, inArray, isNull } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import {
  liveCrewCaptureValid,
  offlineCrewFrontierValid,
  offlineCrewWitness,
} from "@/db/boarding/offline-crew-roll-call-capture";
import {
  answeringReplayAsDuplicate,
  type CLIENT_EVENT_CONFLICT,
  replayVerdict,
} from "@/db/boarding/offline-replay";
import { authorizeCrewRollCallId } from "@/db/boarding/offline-review-refusals";
import {
  causalMeetingDay,
  causalRetractionTarget,
  prepareCausalRollCall,
  refreshCausalRollCall,
} from "@/db/boarding/roll-call-causal-store";
import { markKindIs } from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { crewCredentialSnapshot } from "@/db/crew-and-boats/crew-credential-snapshot";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { captureDepartureBoatSafety } from "@/db/safety/boat-safety";
import {
  bookings,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  rollCallEventsBothSubjects,
  tripAssignments,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { invalidateTrainingPlansForCrewChange } from "@/db/training/training-plan-crew";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import {
  isRollCallCheckpoint,
  RETRACTION_SUPERSEDED,
  type RollCallCheckpoint,
  standingResultMeansSailed,
} from "@/lib/boarding/manifests";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";
import { nowDate } from "@/lib/time/clock";
import { logOfflineRetractionSignals } from "./build";
import { isOnTripCrew } from "./crew";
import {
  rawRollCallCapture,
  recordedRollCallInstant,
  rollCallReplaySubject,
  storedRollCallEvent,
} from "./roll-call";
import {
  acceptedRollCallNote,
  gateOfflineRollCallNote,
  pauseRecapOnMissingAfterDive,
  reclaimReleasedSeat,
  scheduledOrCountingHeads,
  standingCrewRollCall,
} from "./roll-call-gates";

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

/**
 * Record one **assigned crew member's** result at one checkpoint. Append-only
 * history, the same causal projection `recordRollCall` writes for a diver.
 * Observed corrections supersede their basis; a named `cleared` withdraws only
 * its target (ADR 20261112-roll-call-observes-evidence).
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
 *
 * **The `source === "offline"` branch is `recordRollCall`'s, mirrored.** Read
 * the two side by side: dedup on `clientEventId` before any other work and
 * again under the trip lock, the shared capture-validity bound, and the
 * scoped causal projection. They agree because a
 * crew-specific interpretation of any of the three is how a device retry
 * double-writes, or an out-of-order one overwrites, the record of who came back
 * from a dive — and this half exists so a captain offshore can close an
 * after-dive checkpoint at all (H-20260814-where-diveday-sit-between).
 */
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

export type CrewRollCallInput = {
  shopId: string;
  tripId: string;
  personId: string;
  recordedByPersonId: string;
  status: RollCallEventStatus;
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
  /** The same, for the other half of the head count. */
  rollCallWitness?: string;
  liveRecountProof?: { snapshotId: string; witness: string; meetingDay: number };
  note?: string | null;
  occurredAt?: Date;
};

/** Acquire the erasure fence before the trip lock for crew marks and notes. */
async function lockCrewRollCallEvidence(
  tx: DbExecutor,
  input: CrewRollCallInput,
  checkpoint: string,
  source: "live" | "offline",
) {
  const captureCredentials =
    source === "live" && checkpoint === "departure" && input.status === "boarded";
  const mayWriteNote = Boolean(input.note?.trim());
  const mode =
    checkpoint === "departure" && input.status === "not_boarded"
      ? "rewrite"
      : captureCredentials || mayWriteNote
        ? "boarding"
        : null;
  if (mode) await lockBoardingCertificationEvidence(tx, input.shopId, mode);
  return { captureCredentials, mayWriteNote };
}

async function crewCheckpointValid(
  tx: DbExecutor,
  tripId: string,
  checkpoint: RollCallCheckpoint,
  plannedDives: number,
  meetingDay?: number,
) {
  return (
    isRollCallCheckpoint(checkpoint, plannedDives) &&
    (meetingDay === undefined ||
      (meetingDay >= 0 && (await causalMeetingDay(tx, tripId, meetingDay)) === meetingDay))
  );
}

async function earlyCrewReplay(tx: DbExecutor, input: CrewRollCallInput) {
  if (!input.clientEventId) return undefined;
  const replayed = replayVerdict(
    await storedRollCallEvent(tx, input.shopId, input.clientEventId),
    rollCallReplaySubject("crew", input.tripId, input.personId, input),
    "roll_call_events",
  );
  return input.source === "offline" && replayed?.ok && offlineRollCallWitnessEnabled()
    ? undefined
    : replayed;
}

export async function recordCrewRollCall(
  db: AppDb,
  input: CrewRollCallInput,
): Promise<RecordCrewRollCallOutcome> {
  if (input.liveRecountProof && input.meetingDay === undefined)
    input = { ...input, meetingDay: input.liveRecountProof.meetingDay };
  // One instant for the event and the boat snapshot it keeps. An
  // offline tap is never dated after its own sync (`offlineEventInstant`).
  const now = nowDate();
  const occurredAt = recordedRollCallInstant(input, now);
  const outcome = await answeringReplayAsDuplicate(
    () =>
      db.transaction(async (tx): Promise<RecordCrewRollCallOutcome> => {
        const checkpoint = input.checkpoint ?? "departure";
        const source = input.source ?? "live";

        // This checks the event author; crew and divers remain historical subjects of the manifest.
        const authorization = await authorizeCrewRollCallId(
          tx,
          input.shopId,
          input.recordedByPersonId,
          input.clientEventId,
        );
        if (!authorization.ok) return authorization;
        const staffId = authorization.staffId;
        const { captureCredentials, mayWriteNote } = await lockCrewRollCallEvidence(
          tx,
          input,
          checkpoint,
          source,
        );

        const { note: noteInput, noteDisposition } = await gateOfflineRollCallNote(tx, {
          source,
          note: input.note,
          shopId: input.shopId,
          tripId: input.tripId,
          subject: { personId: input.personId },
          snapshotId: input.offlineSnapshotId,
          token: input.offlineErasureEpochToken,
          mayWriteNote,
        });
        const refuse = (reason: Extract<RecordCrewRollCallOutcome, { ok: false }>["reason"]) => ({
          ok: false as const,
          reason,
          ...(noteDisposition ? { noteDisposition } : {}),
        });
        // Idempotency first, exactly as the diver path does it: a sync the device
        // retried (the response never arrived, the tab was closed mid-flight) must
        // not append a second row, and answering `duplicate` before any subject
        // lookup means a replay costs nothing and cannot be refused by a roster
        // that has changed since.
        const replayed = await earlyCrewReplay(tx, input);
        if (replayed) return noteDisposition ? { ...replayed, noteDisposition } : replayed;

        // Same tenancy and trip-status gate the other two writers apply — and the
        // trip's lock, taken here, before the crew member's own seat below
        //. An after-dive `not_boarded`
        // locks that seat and then updates this row
        // (`pauseRecapOnMissingAfterDive`); booking-then-trip deadlocked against
        // the counter on a staffer's seat (`seat-lock-order.postgres.test.ts`).
        // `no key update`, so the event's own foreign-key `KEY SHARE` passes.
        // Bounded like the diver half's `lockSeatDeparture`: behind a stuck
        // holder the tap fails in five seconds with `55P03` rather than with
        // its function.
        await boundLockWaits(tx);
        const [trip] = await tx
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
                source === "offline" ? occurredAt : null,
              ),
            ),
          )
          .limit(1)
          .for("no key update", { of: tripsWithDeleted });
        // Asked again under the trip lock, for `recordRollCall`'s reason: a resent
        // sync can overlap the request it replaced, and only now does that
        // request's commit show.
        const lockedReplay = await earlyCrewReplay(tx, input);
        if (lockedReplay)
          return noteDisposition ? { ...lockedReplay, noteDisposition } : lockedReplay;
        if (!trip) return refuse("trip_unavailable");
        if (
          !(await crewCheckpointValid(
            tx,
            input.tripId,
            checkpoint,
            trip.plannedDives,
            input.meetingDay,
          ))
        ) {
          return refuse("invalid_checkpoint");
        }

        const assigned = await currentRollCallCrew(tx, input.shopId, input.tripId, input.personId);
        if (!assigned) return refuse("crew_not_assigned");
        const crewContext = {
          shopId: input.shopId,
          tripId: input.tripId,
          personId: input.personId,
          checkpoint,
          meetingGeneration: trip.offlineMeetingGeneration,
          incarnation: assigned.incarnation,
        };
        if (
          source === "live" &&
          !(await liveCrewCaptureValid(tx, crewContext, input.liveRecountProof, input.meetingDay))
        )
          return refuse("review_required");
        let crewWitness: ReturnType<typeof offlineCrewWitness> = null;
        if (source === "offline" && offlineRollCallWitnessEnabled()) {
          if (!input.offlineSnapshotId || input.meetingDay === undefined || !input.rollCallWitness)
            return refuse("review_required");
          crewWitness = offlineCrewWitness(crewContext, {
            snapshotId: input.offlineSnapshotId,
            meetingDay: input.meetingDay,
            witness: input.rollCallWitness,
          });
          if (!crewWitness) return refuse("review_required");
          if (input.clientEventId) {
            const stored = await storedRollCallEvent(tx, input.shopId, input.clientEventId);
            const replayed = replayVerdict(
              stored,
              rollCallReplaySubject("crew", input.tripId, input.personId, input),
              "roll_call_events",
            );
            if (replayed?.ok) {
              if (
                stored?.offlineMeetingGeneration !== trip.offlineMeetingGeneration ||
                stored.offlineCrewAssignmentId !== assigned.incarnation
              )
                return refuse("review_required");
              return noteDisposition ? { ...replayed, noteDisposition } : replayed;
            }
          }
          if (
            !(await offlineCrewFrontierValid(tx, {
              ...crewContext,
              snapshotId: input.offlineSnapshotId,
              meetingDay: input.meetingDay,
              captured: crewWitness.frontier,
              observed: input.observedEvidenceIds ?? [],
            }))
          )
            return refuse("review_required");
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
            { shopId: input.shopId, tripId: input.tripId, personId: input.personId, checkpoint },
            input,
          );
          if (!retractsEventId) return refuse(RETRACTION_SUPERSEDED);
        }

        // **The other half of the head count takes the seat back too**
        //.
        //
        // `onTheWaterByRollCall` answers from two tables — the diver trail and,
        // for a staffer who holds a seat on a trip they crew, this one — so the
        // desk is refused when the crew get there first whichever table spoke. The
        // mirror act was the diver table's alone, which left the desk-first
        // ordering open on exactly the seat the diver path cannot cover: a
        // staffer's own seat is the one that fails readiness, so the crew list is
        // often the only place a boarding for them can be written at all. Marked
        // absent at 08:20 because they went straight to the boat, boarded at the
        // rail at 08:25, and the release stood — the seat sellable to a walk-in
        // Lock a passenger seat before writing crew evidence that means its
        // holder sailed. This shares the counter's trip-then-seat lock order.
        // The projection and insert must commit before reclaiming a released
        // seat; a refused event never changes the counter's decision.
        const seat = standingResultMeansSailed(checkpoint, input.status)
          ? ((
              await tx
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
                .limit(1)
                .for("update")
            )[0] ?? null)
          : null;

        const note = await acceptedRollCallNote(noteInput, checkpoint, input.status, () =>
          standingCrewRollCall(tx, {
            shopId: input.shopId,
            tripId: input.tripId,
            personId: input.personId,
            checkpoint,
          }),
        );
        // Any retained note holds the shared erasure fence from before trip/seat
        // locks. A live note or a valid fresh offline snapshot may be retained;
        // an offline snapshot from before a completed erasure keeps its mark but
        // has its text omitted above. Erasure waits for a writer that got here
        // first and sweeps its note before committing.
        const captureAssignedCredentials = captureCredentials && assigned.anonymizedAt === null;
        const credentialSnapshotStartedAt = captureAssignedCredentials ? nowDate() : null;
        const projection = await prepareCausalRollCall(
          tx,
          { shopId: input.shopId, tripId: input.tripId, personId: input.personId, checkpoint },
          { ...input, retractsEventId },
        );
        const [event] = await tx
          .insert(rollCallEventsBothSubjects)
          .values({
            shopId: input.shopId,
            tripId: input.tripId,
            subjectKind: "crew",
            crewPersonId: assigned.personId,
            recordedByPersonId: staffId,
            ...projection,
            checkpoint,
            source,
            clientEventId: input.clientEventId ?? null,
            statementStatus: input.status,
            offlineMeetingGeneration:
              source === "live"
                ? trip.offlineMeetingGeneration
                : (crewWitness?.meetingGeneration ?? null),
            offlineCrewAssignmentId: source === "live" || crewWitness ? assigned.incarnation : null,
            captureContext: {
              ...rawRollCallCapture(input),
              ...(source === "live" && input.liveRecountProof && offlineRollCallWitnessEnabled()
                ? { liveRecountVerified: true }
                : {}),
              ...(source === "offline" && crewWitness && input.offlineSnapshotId
                ? {
                    offlineSnapshotId: input.offlineSnapshotId,
                    offlineWitnessFrontier: crewWitness.frontier,
                  }
                : {}),
            },
            observedEvidenceIds: input.observedEvidenceIds ?? null,
            reconcilesEvidence: input.reconcilesEvidence ?? false,
            retractsEventId: retractsEventId ?? null,
            // No `offlineSnapshotSavedAt`: a seat row keeps it as evidence of
            // which snapshot supplied the *readiness* it boarded on, and a crew
            // member has no readiness to evidence
            // (`roll_call_events_offline_snapshot_seat_only`). It is still an
            // input above, where the staleness bound is computed from it.
            note,
            credentialSnapshot: captureAssignedCredentials
              ? crewCredentialSnapshot(input.shopId, assigned.personId)
              : null,
            credentialSnapshotStartedAt,
            credentialSnapshotCapturedAt: credentialSnapshotStartedAt,
            occurredAt,
          })
          .returning({ id: rollCallEventsBothSubjects.id });
        if (!event) throw new Error("recordCrewRollCall: insert returned no row");
        await refreshCausalRollCall(tx, {
          shopId: input.shopId,
          tripId: input.tripId,
          personId: input.personId,
          checkpoint,
        });
        if (checkpoint === "departure" && input.status === "not_boarded")
          await invalidateTrainingPlansForCrewChange(tx, input.shopId, input.tripId, [
            assigned.personId,
          ]);
        if (credentialSnapshotStartedAt) {
          const finishedAt = nowDate();
          await tx
            .update(rollCallEventsBothSubjects)
            .set(
              finishedAt < credentialSnapshotStartedAt
                ? {
                    credentialSnapshot: null,
                    credentialSnapshotStartedAt: null,
                    credentialSnapshotCapturedAt: null,
                  }
                : { credentialSnapshotCapturedAt: finishedAt },
            )
            .where(
              and(
                eq(rollCallEventsBothSubjects.id, event.id),
                eq(rollCallEventsBothSubjects.shopId, input.shopId),
                markKindIs(rollCallEventsBothSubjects, "crew"),
              ),
            );
        }
        await pauseRecapOnMissingAfterDive(tx, { ...input, checkpoint });
        // The seat was released and the rail has now said the person sailed, so it
        // comes back with them — the same consequence, the same trail lines and the
        // same one-direction rule as the diver path's (`reclaimReleasedSeat`).
        if (seat?.status === "no_show") {
          await reclaimReleasedSeat(tx, {
            shopId: input.shopId,
            tripId: input.tripId,
            bookingId: seat.id,
            personId: assigned.personId,
            recordedByPersonId: staffId,
            occurredAt,
            missingAfterDive: input.status === "not_boarded",
          });
        }
        return { ok: true, eventId: event.id, ...(noteDisposition ? { noteDisposition } : {}) };
      }),
    {
      indexName: "roll_call_events_shop_client_event_unique",
      clientEventId: input.clientEventId,
      source: input.clientEventId ? "offline" : input.source,
      subject: rollCallReplaySubject("crew", input.tripId, input.personId, input),
      stored: (clientEventId) => storedRollCallEvent(db, input.shopId, clientEventId),
    },
  );
  // Same push signal the other head-count writes raise: this changes whether
  // the checkpoint reads complete on every device holding the manifest open —
  // and, as on the diver path, a duplicate offline replay changed nothing, so
  // it raises none.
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
