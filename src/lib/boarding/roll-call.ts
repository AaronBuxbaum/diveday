/**
 * The roll-call vocabulary and the rules that read a result, re-exported from `manifests.ts`.
 * Bundled into the offline service worker, so it imports nothing (ADR 20260815-roll-call-order-is-a-property-of-the-data).
 */

/**
 * Every status a roll-call event row can record, in storage order: the one definition behind the
 * DB enum and the live and offline validators. `cleared` is an append-only retraction of an
 * earlier statement, never a standing state; the standing states are {@link RollCallState}.
 */
export const ROLL_CALL_EVENT_STATUSES = ["boarded", "not_boarded", "cleared"] as const;

export type RollCallEventStatus = (typeof ROLL_CALL_EVENT_STATUSES)[number];

/**
 * Who a roll-call mark is about: a `seat` booking or an assigned `crew` member
 * (ADR 20260804-crew-roll-call-is-per-person); one ledger, one newest-wins read.
 */
export const ROLL_CALL_SUBJECT_KINDS = ["seat", "crew"] as const;

export type RollCallSubjectKind = (typeof ROLL_CALL_SUBJECT_KINDS)[number];

/**
 * Oldest projection revision first. A sequence selects a materialized row;
 * it never establishes observation between original statements. Audit clocks
 * have their separate comparator below; SQL uses the same sequence rule.
 */
export function compareMarkOrder(
  a: { occurredAt: Date; createdAt: Date; seq: number },
  b: { occurredAt: Date; createdAt: Date; seq: number },
): number {
  return a.seq - b.seq;
}

/** Capture-time order for audit and non-roll-call timelines, never supersession. */
export function compareAuditMarkOrder(
  a: { occurredAt: Date; createdAt: Date; seq: number },
  b: { occurredAt: Date; createdAt: Date; seq: number },
): number {
  return (
    a.occurredAt.getTime() - b.occurredAt.getTime() ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    a.seq - b.seq
  );
}

export type RollCallState = "awaiting" | "boarded" | "not_boarded";

/**
 * A named retraction cannot be applied to its exact target. A rejected dock undo invalidates that
 * device's old ashore exemption without inventing an aboard statement or superseding missing evidence.
 */
export const RETRACTION_SUPERSEDED = "retraction_superseded";

export type RollCallCheckpoint = "departure" | `after_dive_${number}`;

export function rollCallCheckpoints(plannedDives: number): RollCallCheckpoint[] {
  const safeCount = Math.max(1, Math.min(5, Math.trunc(plannedDives)));
  return [
    "departure",
    ...Array.from({ length: safeCount }, (_, index) => `after_dive_${index + 1}` as const),
  ];
}

/**
 * A checkpoint's place in the day: the dock is 0, after dive N is N. "Earlier"
 * is read off this, never off where a checkpoint happens to sit in a list.
 */
export function rollCallCheckpointOrdinal(checkpoint: RollCallCheckpoint): number {
  if (checkpoint === "departure") return 0;
  const dive = Number(checkpoint.slice("after_dive_".length));
  return Number.isFinite(dive) ? dive : Number.POSITIVE_INFINITY;
}

export function isRollCallCheckpoint(
  value: string,
  plannedDives: number,
): value is RollCallCheckpoint {
  return rollCallCheckpoints(plannedDives).some((checkpoint) => checkpoint === value);
}

export type RollCallRecord = {
  state: Exclude<RollCallState, "awaiting">;
  evidenceConflict?: boolean;
  occurredAt: Date;
  recordedByName: string;
  /** Carried forward from a departure `not_boarded`, not recorded at this checkpoint. */
  implied?: boolean;
  /** After-dive checkpoints only (ADR 20260828-a-missing-diver-gets-a-sentence); absent when carried forward. */
  note?: string | null;
  /** The stored `roll_call_events` id; a carried-forward result keeps its source event's id. */
  eventId?: string;
  /** An earlier meeting day's "did not come back" carried onto today. */
  fromEarlierDay?: boolean;
};

/** One bound for the form, both server actions and the offline queue, so sync never refuses typed text. */
export const ROLL_CALL_NOTE_MAX = 300;

/**
 * Whether a roll-call event may carry a note (ADR 20260828-a-missing-diver-gets-a-sentence): after a
 * dive only, when raising the alarm or retracting one that stands — never on an ordinary boarded tap.
 */
export function rollCallNoteAllowed(
  checkpoint: RollCallCheckpoint,
  status: RollCallEventStatus,
  standing: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): boolean {
  if (checkpoint === "departure") return false;
  // Raising it: this event *is* the statement that somebody is unaccounted for.
  if (status === "not_boarded") return true;
  // Unsaying one that stands — the positive sighting, and the mis-tap undo.
  return isNotBackAboard(checkpoint, standing);
}

/**
 * Whether one standing result means this person went to sea: `boarded` anywhere, or `not_boarded`
 * after a dive (missing, but sailed). A departure `not_boarded` is never-left, so false.
 * Standing results only: superseded rows and `cleared` undos must already be collapsed.
 */
export function standingResultMeansSailed(
  checkpoint: string,
  status: RollCallEventStatus,
): boolean {
  if (status === "boarded") return true;
  return status === "not_boarded" && checkpoint !== "departure";
}

/**
 * After a dive, `not_boarded` means did not come back — the missing-diver alarm; at departure it means
 * never left. today-reader.test.ts asserts this against `isAccountedForAfterDive`.
 */
export function isNotBackAboard(
  checkpoint: RollCallCheckpoint,
  rollCall: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): boolean {
  if (checkpoint === "departure") return false;
  if (rollCall?.state !== "not_boarded") return false;
  // Carried forward from the dock (see `carryForwardNotBoarded`): a diver who
  // never left is accounted for at every later checkpoint, not missing from it.
  return rollCall.implied !== true;
}

/**
 * Fills the departure `not_boarded` default (`implied`) across later checkpoints until an explicit
 * result breaks it; never fabricates `boarded`. Only departure is a source: an after-dive
 * `not_boarded` is a missing diver and must never satisfy a later count. Pass checkpoints in order;
 * `cleared` is already collapsed upstream. Shared with the offline copy.
 */
export function carryForwardNotBoarded<
  T extends Pick<RollCallRecord, "state" | "implied" | "evidenceConflict">,
>(perCheckpoint: readonly (T | undefined)[]): (T | undefined)[] {
  let carried: T | undefined;
  return perCheckpoint.map((result, index) => {
    if (result) {
      carried =
        index === 0 && result.state === "not_boarded" && !result.evidenceConflict
          ? result
          : undefined;
      return result;
    }
    // Spreading a generic widens past `T`; the carried record is the dock's own, unchanged.
    return carried ? ({ ...carried, implied: true } as T) : undefined;
  });
}

/** Whether a standing `boarded` sits at any earlier checkpoint; pass the earlier results. */
export function boardedBefore(
  earlier: ReadonlyArray<Pick<RollCallRecord, "state"> | null | undefined>,
): boolean {
  return earlier.some((record) => record?.state === "boarded");
}

/**
 * Whether a roll-call row still shows readiness: always at the dock; after a dive only for someone
 * not boarded earlier (absent reads as not). Never on a not-back-aboard row, which is the alarm.
 * Shared by the live manifest and the offline copy.
 */
export function blockedAtRail(input: {
  ready: boolean;
  isDeparture: boolean;
  boardedEarlier?: boolean;
  notBackAboard: boolean;
}): boolean {
  if (input.ready) return false;
  if (input.isDeparture) return true;
  return input.boardedEarlier !== true && !input.notBackAboard;
}

/** The readiness blockers that are a physician's word, not paperwork. */
export type MedicalHoldCode = "medical_not_cleared" | "medical_review";

/**
 * The medical blocker a row names after a dive for a diver boarded over it (ADR
 * 20260827-the-departure-is-two-working-surfaces; H-20261009-rider-snorkeler-medical): a warning, never
 * "Blocked" and never a gate. Quiet where `blockedAtRail` shows Blocked and on not-back-aboard rows.
 * A physician's "no" outranks an open review. Shared live and offline.
 */
export function medicalHoldAfterDive(input: {
  checkpoint: RollCallCheckpoint;
  boardedEarlier?: boolean;
  notBackAboard: boolean;
  blockerCodes: readonly string[];
}): MedicalHoldCode | null {
  if (input.checkpoint === "departure") return null;
  if (input.boardedEarlier !== true || input.notBackAboard) return null;
  if (input.blockerCodes.includes("medical_not_cleared")) return "medical_not_cleared";
  if (input.blockerCodes.includes("medical_review")) return "medical_review";
  return null;
}

/**
 * A cancelled departure's roll call, from `rollCallOpenOnTrip`: `closed` if nobody was counted before
 * the cancel (writes refused), `still_counting` otherwise. Null when not cancelled.
 */
export type CancelledRollCall = "closed" | "still_counting";

export function cancelledRollCall(input: {
  cancelled: boolean;
  rollCallOpen: boolean;
}): CancelledRollCall | null {
  if (!input.cancelled) return null;
  return input.rollCallOpen ? "still_counting" : "closed";
}
