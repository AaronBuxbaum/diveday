import { and, eq, sql } from "drizzle-orm";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import { requireActiveStaffId } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import {
  answeringReplayAsDuplicate,
  type CLIENT_EVENT_CONFLICT,
  type ReplayVerdict,
  replayVerdict,
  type StoredOfflineEvent,
} from "@/db/boarding/offline-replay";
import { lockReviewConfirmation } from "@/db/boarding/offline-review-refusals";
import {
  causalMeetingDay,
  causalRetractionTarget,
  prepareCausalRollCall,
  refreshCausalRollCall,
} from "@/db/boarding/roll-call-causal-store";
import { markKindIs, markSubjectId } from "@/db/boarding/roll-call-subject";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { asOneOf } from "@/db/platform/sql-values";
import { captureDepartureBoatSafety } from "@/db/safety/boat-safety";
import { rollCallEventsBothSubjects } from "@/db/schema";
import {
  isRollCallCheckpoint,
  RETRACTION_SUPERSEDED,
  type RollCallCheckpoint,
  type RollCallRecord,
  standingResultMeansSailed,
} from "@/lib/boarding/manifests";
import { offlineEventInstant } from "@/lib/boarding/offline-events";
import { offlineRollCallWitnessEnabled } from "@/lib/boarding/offline-roll-call-witness";
import type { RollCallEventStatus, RollCallSubjectKind } from "@/lib/boarding/roll-call";
import { ROLL_CALL_EVENT_STATUSES } from "@/lib/boarding/roll-call";
import { type RollCallIntent, rollCallIntentKey } from "@/lib/boarding/roll-call-causality";
import { nowDate } from "@/lib/time/clock";
import { logOfflineRetractionSignals } from "./build";
import {
  acceptedRollCallNote,
  gateOfflineRollCallNote,
  pauseRecapOnMissingAfterDive,
  reclaimReleasedSeat,
} from "./roll-call-gates";

/** What a tap says, whoever it is about. */
export type RollCallMarkInput = {
  shopId: string;
  tripId: string;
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
  rollCallWitness?: string;
  liveRecountProof?: { snapshotId: string; witness: string; meetingDay: number };
  /**
   * What the crew observed about a person who is unaccounted for. Kept only
   * at an after-dive checkpoint (`rollCallNoteAllowed`) — a note posted at
   * departure is dropped rather than written, so the append-only trail takes
   * no free text a surface never offered.
   */
  note?: string | null;
  occurredAt?: Date;
};

type NoteDisposition = "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
type SharedRefusal =
  | "staff_not_found"
  | "invalid_checkpoint"
  | "review_required"
  | typeof RETRACTION_SUPERSEDED
  | typeof CLIENT_EVENT_CONFLICT
  | "snapshot_invalid";
type Marked = {
  ok: true;
  eventId: string;
  duplicate?: boolean;
  noteDisposition?: NoteDisposition;
};
export type MarkOutcome<Refusal extends string> =
  | Marked
  | {
      ok: false;
      reason: Refusal | SharedRefusal;
      notApplied?: true;
      noteDisposition?: NoteDisposition;
    };

type EventColumns = typeof rollCallEventsBothSubjects.$inferInsert;
type StoredMark = NonNullable<Awaited<ReturnType<typeof storedRollCallEvent>>>;
type Refused<Refusal extends string> = { ok: false; reason: Refusal | SharedRefusal };

/** The tap with its defaults settled, as both sides read it. */
export type Tap = {
  checkpoint: RollCallCheckpoint;
  source: "live" | "offline";
  occurredAt: Date;
  /**
   * The answer owed to a witnessed device resending a mark already stored:
   * the duplicate, or a review when `sameCapture` says the boat has moved on.
   * Null when nothing is stored under its id.
   */
  witnessedReplay: (
    sameCapture: (stored: StoredMark) => boolean,
  ) => Promise<ReplayVerdict | { ok: false; reason: "review_required" } | null>;
};

/** The subject, proved to belong on this boat under its lock. */
export type AdmittedSubject<Refusal extends string> = {
  ok: true;
  subject: Pick<EventColumns, "subjectKind" | "bookingId" | "crewPersonId">;
  /** The device's signed capture, or null when it carried none. */
  witness: { meetingGeneration: number; frontier: string[] } | null;
  liveRecountVerified: boolean;
  physicalPresenceOnly?: boolean;
  meetingGeneration: number;
  assignment: Pick<EventColumns, "offlineAssignmentGeneration" | "offlineCrewAssignmentId">;
  standing: () => Promise<Pick<RollCallRecord, "state"> | undefined>;
  /** Asked once the tap itself is accepted, and before the row is written. */
  beforeWrite: () => Promise<
    | Refused<Refusal>
    | {
        ok: true;
        evidence: Partial<PgInsertValue<typeof rollCallEventsBothSubjects>>;
        /** The seat this person holds, when the counter had released it. */
        releasedSeat: { bookingId: string; personId: string } | null;
      }
  >;
  /** Runs once the row stands; what it returns finishes that row. */
  afterWrite: () => Promise<Partial<EventColumns> | null>;
};

/** Everything a diver's mark and a crew member's do not share. */
export type RollCallSide<Input extends RollCallMarkInput, Refusal extends string> = {
  kind: RollCallSubjectKind;
  subjectOf: (input: Input) => { bookingId: string } | { personId: string };
  /** Which hold on the erasure fence this tap needs, taken before the trip lock. */
  evidenceLock: (input: Input) => "boarding" | "rewrite" | null;
  /** Whether a stored mark no witness vouched for is sent to review before the trip is locked. */
  reviewsUnwitnessedReplay: boolean;
  /** Locks the departure. What it returns is asked after the replay question is asked again. */
  lock: (
    tx: AppTransaction,
    input: Input,
    tap: Tap,
  ) => Promise<() => Promise<Refused<Refusal> | ReplayVerdict | AdmittedSubject<Refusal>>>;
  /** The live review confirmation: only a seat has one. */
  review?: {
    malformed: (input: Input) => boolean;
    refusedBefore: (input: Input) => MarkOutcome<Refusal> | null;
    settle: (
      tx: AppTransaction,
      input: Input,
      outcome: MarkOutcome<Refusal>,
    ) => Promise<MarkOutcome<Refusal>>;
  };
};

/**
 * The roll-call event this shop already holds under a device's
 * `clientEventId`, with the subject it is about, or undefined. The offline
 * replay check (`replayVerdict`): asked before any work and again under the
 * writer's lock (`writeRollCallMark`).
 *
 * Seat and crew marks share one id namespace, so the subject names its kind:
 * a crew replay under an id a seat mark already holds is a conflict, never a
 * duplicate that would let the device mark a crew tap applied when nothing
 * about that crew member was written.
 */
async function storedRollCallEvent(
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
      status:
        sql`coalesce(${rollCallEventsBothSubjects.statementStatus}, ${rollCallEventsBothSubjects.status})`.mapWith(
          asOneOf(ROLL_CALL_EVENT_STATUSES),
        ),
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
                eq(rollCallEventsBothSubjects.bookingId, markSubjectId(existing)),
              )
            : and(
                markKindIs(rollCallEventsBothSubjects, "crew"),
                eq(rollCallEventsBothSubjects.crewPersonId, markSubjectId(existing)),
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
function rollCallReplaySubject(
  kind: RollCallSubjectKind,
  tripId: string,
  subjectId: string,
  event: RollCallIntent,
) {
  return `${kind}:${tripId}/${subjectId}/${rollCallIntentKey(event)}`;
}

/** Use the device instant only for offline observations, bounded by receipt time. */
function recordedRollCallInstant(
  input: { source?: "live" | "offline"; occurredAt?: Date },
  now: Date,
): Date {
  return input.source === "offline"
    ? offlineEventInstant(input.occurredAt, now)
    : (input.occurredAt ?? now);
}

function rawRollCallCapture(input: {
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

export const boardsLiveAtDeparture = (input: RollCallMarkInput) =>
  (input.source ?? "live") === "live" &&
  (input.checkpoint ?? "departure") === "departure" &&
  input.status === "boarded";

export async function checkpointIsOnThisTrip(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; meetingDay?: number },
  checkpoint: RollCallCheckpoint,
  plannedDives: number,
): Promise<boolean> {
  return (
    isRollCallCheckpoint(checkpoint, plannedDives) &&
    (input.meetingDay === undefined ||
      (input.meetingDay >= 0 &&
        (await causalMeetingDay(tx, input, input.meetingDay)) === input.meetingDay))
  );
}

/**
 * **The one write behind every roll call mark**, a diver's (`recordRollCall`)
 * or a crew member's (`recordCrewRollCall`). Append-only history: observed
 * corrections supersede their basis; a named `cleared` withdraws only its
 * target (ADR 20261112-roll-call-observes-evidence).
 */
export async function writeRollCallMark<Input extends RollCallMarkInput, Refusal extends string>(
  db: AppDb,
  posted: Input,
  side: RollCallSide<Input, Refusal>,
): Promise<MarkOutcome<Refusal>> {
  const input =
    posted.liveRecountProof && posted.meetingDay === undefined
      ? { ...posted, meetingDay: posted.liveRecountProof.meetingDay }
      : posted;
  // One instant for the event and the boat snapshot it keeps. An
  // offline tap is never dated after its own sync (`offlineEventInstant`).
  const occurredAt = recordedRollCallInstant(input, nowDate());
  const outcome = await answeringReplayAsDuplicate<MarkOutcome<Refusal>>(
    () =>
      db.transaction(async (tx) => {
        // This checks the event author; crew and divers remain historical subjects of the manifest.
        const staffId = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
        if (!staffId) return { ok: false, reason: "staff_not_found" };
        if (
          input.clientEventId &&
          (await lockReviewConfirmation(tx, input.shopId, input.clientEventId))
        )
          return (
            side.review?.refusedBefore(input) ?? { ok: false, reason: "client_event_conflict" }
          );
        const written = side.review?.malformed(input)
          ? { ok: false as const, reason: "review_required" as const }
          : await writeUnderTripLock(tx, input, side, staffId, occurredAt);
        return side.review ? side.review.settle(tx, input, written) : written;
      }),
    {
      indexName: "roll_call_events_shop_client_event_unique",
      clientEventId: input.clientEventId,
      source: input.clientEventId ? "offline" : input.source,
      subject: replaySubjectOf(input, side),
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

function replaySubjectOf<Input extends RollCallMarkInput, Refusal extends string>(
  input: Input,
  side: RollCallSide<Input, Refusal>,
) {
  const subject = side.subjectOf(input);
  return rollCallReplaySubject(
    side.kind,
    input.tripId,
    "bookingId" in subject ? subject.bookingId : subject.personId,
    input,
  );
}

/** Whether the mark already stored under this device's id answers the tap. */
function replayQuestions<Input extends RollCallMarkInput, Refusal extends string>(
  tx: AppTransaction,
  input: Input,
  side: RollCallSide<Input, Refusal>,
  source: "live" | "offline",
) {
  const ask = async () => {
    if (!input.clientEventId) return null;
    const stored = await storedRollCallEvent(tx, input.shopId, input.clientEventId);
    const verdict = replayVerdict(stored, replaySubjectOf(input, side), "roll_call_events");
    return stored && verdict ? { stored, verdict } : null;
  };
  return {
    answered: async (): Promise<
      ReplayVerdict | { ok: false; reason: "review_required" } | null
    > => {
      const replay = await ask();
      if (!replay) return null;
      if (source !== "offline" || !replay.verdict.ok || !offlineRollCallWitnessEnabled())
        return replay.verdict;
      return side.reviewsUnwitnessedReplay && !replay.stored.witnessBound
        ? { ok: false, reason: "review_required" }
        : null;
    },
    witnessedReplay: async (sameCapture: (stored: StoredMark) => boolean) => {
      if (source !== "offline" || !offlineRollCallWitnessEnabled()) return null;
      const replay = await ask();
      if (!replay?.verdict.ok) return null;
      return sameCapture(replay.stored)
        ? replay.verdict
        : { ok: false as const, reason: "review_required" as const };
    },
  };
}

/** The statement a `cleared` takes back, once proved standing (`retracts_event_id`). */
async function retractionOf(
  tx: AppTransaction,
  input: RollCallMarkInput,
  subject: Parameters<typeof causalRetractionTarget>[1],
): Promise<{ ok: true; eventId?: string } | { ok: false }> {
  if (input.status !== "cleared") return { ok: true };
  const named =
    input.observedEvidenceIds !== undefined ||
    !!input.retractsEventId ||
    !!input.retractsClientEventId;
  if (!named) return { ok: subject.checkpoint === "departure" };
  if (input.reconcilesEvidence) return { ok: true };
  const eventId = await causalRetractionTarget(tx, subject, input);
  return eventId ? { ok: true, eventId } : { ok: false };
}

async function writeUnderTripLock<Input extends RollCallMarkInput, Refusal extends string>(
  tx: AppTransaction,
  input: Input,
  side: RollCallSide<Input, Refusal>,
  staffId: string,
  occurredAt: Date,
): Promise<MarkOutcome<Refusal>> {
  const checkpoint = input.checkpoint ?? "departure";
  const source = input.source ?? "live";
  const trip = { shopId: input.shopId, tripId: input.tripId };
  const subject = side.subjectOf(input);
  const causalSubject = { ...trip, ...subject, checkpoint };
  const mayWriteNote = Boolean(input.note?.trim());
  const fence = side.evidenceLock(input) ?? (mayWriteNote ? "boarding" : null);
  if (fence) await lockBoardingCertificationEvidence(tx, input.shopId, fence);

  const { note, noteDisposition } = await gateOfflineRollCallNote(tx, {
    source,
    note: input.note,
    ...trip,
    subject,
    snapshotId: input.offlineSnapshotId,
    token: input.offlineErasureEpochToken,
    mayWriteNote,
  });
  const answer = <Outcome extends object>(outcome: Outcome) =>
    noteDisposition ? { ...outcome, noteDisposition } : outcome;
  const refuse = (reason: Refusal | SharedRefusal) => answer({ ok: false as const, reason });

  // Asked before any subject lookup, so a replay cannot be refused by a roster
  // that has changed since.
  const replay = replayQuestions(tx, input, side, source);
  const earlyReplay = await replay.answered();
  if (earlyReplay) return answer(earlyReplay);
  const admit = await side.lock(tx, input, {
    checkpoint,
    source,
    occurredAt,
    witnessedReplay: replay.witnessedReplay,
  });
  // **Asked again, under the lock** (`checkInBooking` does the same). A
  // device that gave up on a slow sync resends the same id while the request
  // it abandoned may still be running here, holding this lock. The question
  // above was answered before that request committed; asked now, it sees the
  // commit. Without this the replay of a `cleared` reads its own first copy
  // as the newest row and is refused as `retraction_superseded`, and a
  // replayed mark reaches the insert and fails on the unique index.
  const lockedReplay = await replay.answered();
  if (lockedReplay) return answer(lockedReplay);
  const admitted = await admit();
  if (!("subject" in admitted)) return answer(admitted);

  // A device may change its clock after saving, including an older queue
  // without observed context. Clocks cannot invalidate its evidence; the
  // snapshot/erasure/readiness checks remain independent gates.
  if (source === "offline" && (!input.clientEventId || !input.offlineSnapshotSavedAt))
    return refuse("snapshot_invalid");
  const retraction = await retractionOf(tx, input, causalSubject);
  if (!retraction.ok) return refuse(RETRACTION_SUPERSEDED);
  const ready = await admitted.beforeWrite();
  if (!ready.ok) return refuse(ready.reason);

  const { witness } = admitted;
  const projection = await prepareCausalRollCall(tx, causalSubject, {
    ...input,
    retractsEventId: retraction.eventId,
  });
  const [event] = await tx
    .insert(rollCallEventsBothSubjects)
    .values({
      ...ready.evidence,
      ...admitted.assignment,
      ...trip,
      ...admitted.subject,
      recordedByPersonId: staffId,
      ...projection,
      checkpoint,
      source,
      clientEventId: input.clientEventId ?? null,
      statementStatus: input.status,
      offlineMeetingGeneration:
        source === "live" ? admitted.meetingGeneration : (witness?.meetingGeneration ?? null),
      captureContext: {
        ...rawRollCallCapture(input),
        ...(source === "live" && admitted.liveRecountVerified ? { liveRecountVerified: true } : {}),
        ...(source === "offline" && witness && input.offlineSnapshotId
          ? { offlineSnapshotId: input.offlineSnapshotId, offlineWitnessFrontier: witness.frontier }
          : {}),
        // Personal blocker reasons live only in readinessBlockers, whose
        // erasure sweep removes them. Capture context keeps retry intent.
        ...(admitted.physicalPresenceOnly ? { physicalPresenceOnly: true } : {}),
      },
      observedEvidenceIds: input.observedEvidenceIds ?? null,
      reconcilesEvidence: input.reconcilesEvidence ?? false,
      retractsEventId: retraction.eventId ?? null,
      note: await acceptedRollCallNote(note, checkpoint, input.status, admitted.standing),
      occurredAt,
    })
    .returning({ id: rollCallEventsBothSubjects.id });
  if (!event) throw new Error("writeRollCallMark: insert returned no row");
  await refreshCausalRollCall(tx, causalSubject);
  const finished = await admitted.afterWrite();
  if (finished)
    await tx
      .update(rollCallEventsBothSubjects)
      .set(finished)
      .where(
        and(
          eq(rollCallEventsBothSubjects.id, event.id),
          eq(rollCallEventsBothSubjects.shopId, input.shopId),
          markKindIs(rollCallEventsBothSubjects, side.kind),
        ),
      );
  await pauseRecapOnMissingAfterDive(tx, { ...input, checkpoint });
  // **Both statements that mean the person sailed, not the boarding alone.**
  // After-dive marks are made with no signal and arrive hours later, so the
  // desk may already have released a seat whose diver is still in the water.
  if (ready.releasedSeat && standingResultMeansSailed(checkpoint, input.status)) {
    await reclaimReleasedSeat(tx, {
      ...trip,
      ...ready.releasedSeat,
      recordedByPersonId: staffId,
      occurredAt,
      // Two facts, two trail lines: "the boat carried somebody the desk had
      // written off" and "the desk wrote off somebody the crew then reported
      // missing" are what an owner reconciling the departure needs told
      // apart, and the second is the one that matters at 18:00.
      missingAfterDive: input.status === "not_boarded",
    });
  }
  return answer({ ok: true as const, eventId: event.id });
}
