import { countParticipants } from "@/lib/bookings/participant-types";
import { physicalPeople } from "./manifest-person-counts";
import type {
  BuddyAlert,
  CrewIncompleteReason,
  CrewRollCallCounts,
  ManifestBuddyTeam,
  ManifestCrewMember,
  ManifestDiverInput,
  RollCallCompleteness,
  RollCallIncompleteReason,
  TripManifest,
} from "./manifest-types";
import type { ReadinessResult } from "./readiness";
import type { RollCallCheckpoint, RollCallRecord } from "./roll-call";
import { compareMarkOrder, isNotBackAboard, isRollCallCheckpoint } from "./roll-call";

/** Re-exported from `./roll-call`, which the service worker bundles and so must import nothing. */
export type {
  MedicalHoldCode,
  RollCallCheckpoint,
  RollCallRecord,
} from "./roll-call";

/** A missing live readiness read must fail closed on the offline manifest. */
function unavailableReadiness(): ReadinessResult {
  return {
    status: "blocked",
    blockers: [{ code: "readiness_unavailable" }],
  };
}

export {
  blockedAtRail,
  boardedBefore,
  carryForwardNotBoarded,
  isNotBackAboard,
  isRollCallCheckpoint,
  medicalHoldAfterDive,
  RETRACTION_SUPERSEDED,
  ROLL_CALL_NOTE_MAX,
  rollCallCheckpointOrdinal,
  rollCallCheckpoints,
  rollCallNoteAllowed,
  standingResultMeansSailed,
} from "./roll-call";

/**
 * The highest dive number any live recorded roll-call checkpoint refers to (0 if none), so a
 * dive-count edit cannot orphan history. Why: `docs/engineering/code-notes/lib-boarding-manifests.md`, "maxRecordedDiveNumber".
 */
export function maxRecordedDiveNumber(
  events: readonly {
    bookingId: string;
    checkpoint: string;
    status: string;
    occurredAt: Date;
    createdAt: Date;
    /** Pass it when selected: events in one transaction tie on `createdAt`, and the order decides whether a `cleared` undoes a live result. */
    seq: number;
    day?: number;
  }[],
): number {
  const latestByKey = new Map<string, (typeof events)[number]>();
  for (const event of events) {
    const key = `${event.bookingId}\u0000${event.checkpoint}\u0000${event.day ?? 0}`;
    const current = latestByKey.get(key);
    if (!current || compareMarkOrder(event, current) > 0) {
      latestByKey.set(key, event);
    }
  }

  let max = 0;
  for (const event of latestByKey.values()) {
    if (event.status === "cleared") continue;
    const match = /^after_dive_(\d+)$/.exec(event.checkpoint);
    if (!match) continue;
    const diveNumber = Number(match[1]);
    if (diveNumber > max) max = diveNumber;
  }
  return max;
}

/**
 * Recorded ashore: a dock "never left" or its carried-forward default, not an after-dive
 * "did not come back". A crew member recorded ashore is not a body the boat can count aboard.
 */
export function isRecordedAshore(
  checkpoint: RollCallCheckpoint,
  rollCall: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): boolean {
  if (rollCall?.evidenceConflict || rollCall?.state !== "not_boarded") return false;
  return !isNotBackAboard(checkpoint, rollCall);
}

/**
 * What a roll-call record means for the row that shows it: one derivation for the diver list,
 * crew list, button stack and offline manifest, so none can show a missing diver as handled.
 */
export type RollCallRowState = {
  /** A human recorded this person aboard here. */
  boarded: boolean;
  /** Recorded not-boarded at this checkpoint; a carried-forward one is not undoable and takes no note. */
  recordedNotBoarded: boolean;
  /** Recorded not-boarded, and it means "never left the dock", not "did not come back". */
  explicitNotBoarded: boolean;
  /** Carried forward from the dock rather than said here. */
  impliedNotBoarded: boolean;
  /** After a dive: a human said they did not return to the boat. */
  notBackAboard: boolean;
  /** Whether a human has said anything about this person *at this checkpoint*. */
  recordedHere: boolean;
};

/** The tones a recorded result resolves to; `src/components/row-tones.ts` is pinned against it. */
export type RollCallRecordedTone = "notBackAboard" | "boarded" | "notBoarded" | "notBoardedImplied";

export function rollCallRowState(
  checkpoint: RollCallCheckpoint,
  rollCall: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): RollCallRowState {
  const rc = rollCall;
  const recordedNotBoarded = rc?.state === "not_boarded" && rc.implied !== true;
  const notBackAboard = isNotBackAboard(checkpoint, rc);
  return {
    boarded: rc?.state === "boarded",
    recordedNotBoarded,
    explicitNotBoarded: recordedNotBoarded && !notBackAboard,
    impliedNotBoarded: rc?.state === "not_boarded" && rc.implied === true,
    notBackAboard,
    recordedHere: !!rc && !rc.implied,
  };
}

/**
 * The fill a recorded result wears: not-back-aboard, then aboard, then the two ashore flavours.
 * `null` means nothing recorded here; the caller styles an untouched row.
 */
export function rollCallRecordedTone(state: RollCallRowState): RollCallRecordedTone | null {
  if (state.notBackAboard) return "notBackAboard";
  if (state.boarded) return "boarded";
  if (state.explicitNotBoarded) return "notBoarded";
  if (state.impliedNotBoarded) return "notBoardedImplied";
  return null;
}

export function buddyAlertFor(
  checkpoint: RollCallCheckpoint,
  self: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
  teammates: ReadonlyArray<
    Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined
  >,
): BuddyAlert | null {
  // Only someone who is themselves aboard can be "back without their team".
  if (self?.state !== "boarded") return null;
  // A recorded non-return always outranks the informational re-pairing
  // prompt, including on a crew row shared by several teams.
  if (teammates.some((mate) => isNotBackAboard(checkpoint, mate))) return "separated_after_dive";
  if (teammates.some((mate) => isRecordedAshore(checkpoint, mate))) return "teammate_ashore";
  if (checkpoint === "departure" && teammates.some((mate) => mate?.state !== "boarded")) {
    return "separated_dock";
  }
  return null;
}

/** Whether one teammate's record is the one that raises the alert at this checkpoint. */
function teammateRaisesAlert(
  checkpoint: RollCallCheckpoint,
  mate: MaybeRollCall,
  alert: BuddyAlert,
): boolean {
  if (alert === "teammate_ashore") return isRecordedAshore(checkpoint, mate);
  if (alert === "separated_after_dive") return isNotBackAboard(checkpoint, mate);
  return mate?.state !== "boarded" && !isRecordedAshore(checkpoint, mate);
}

/**
 * Full names of the teammates whose records raise the buddy alert, in team order, from the same
 * predicate as `buddyAlertFor`. Unresolvable teammates are dropped.
 */
function buddyMissingNamesIn(
  checkpoint: RollCallCheckpoint,
  self: MaybeRollCall,
  teams: ReadonlyArray<ManifestBuddyTeam | null | undefined>,
  byBooking: ReadonlyMap<string, MaybeRollCall>,
  byCrewId: ReadonlyMap<string, MaybeRollCall>,
): string[] {
  if (self?.state !== "boarded") return [];
  const alert = buddyAlertFor(checkpoint, self, teammateRollCallsIn(teams, byBooking, byCrewId));
  if (!alert) return [];
  return teams.flatMap((team) =>
    (team?.others ?? []).flatMap((other) => {
      const known =
        other.kind === "diver" ? byBooking.has(other.bookingId) : byCrewId.has(other.personId);
      if (!known) return [];
      const record =
        other.kind === "diver" ? byBooking.get(other.bookingId) : byCrewId.get(other.personId);
      return teammateRaisesAlert(checkpoint, record, alert) ? [other.fullName] : [];
    }),
  );
}

/** One crew member, reduced to the only field a head count reads. */
export type CrewRollCallSubject = {
  rollCall?: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict">;
};

/**
 * The crew half of "who is unaccounted for", through the diver predicates. Absence is awaiting,
 * never accounted for, so an older offline snapshot with no crew results fails closed.
 */
export function crewRollCallCounts(
  checkpoint: RollCallCheckpoint,
  crew: readonly CrewRollCallSubject[],
): CrewRollCallCounts {
  const crewAshore = crew.filter((member) => isRecordedAshore(checkpoint, member.rollCall)).length;
  return {
    crewAssigned: crew.length,
    crewAwaiting: crew.filter((member) => !member.rollCall || member.rollCall.evidenceConflict)
      .length,
    crewNotBackAboard: crew.filter((member) => isNotBackAboard(checkpoint, member.rollCall)).length,
    crewAshore,
  };
}

/**
 * Whether every rostered crew member is accounted for here: at least one aboard, and everybody
 * accounted for. Shared by the manifest and the evening close (ADR 20260904-reef-all-the-way-down).
 */
export function crewIsAccountedFor(
  checkpoint: RollCallCheckpoint,
  crew: readonly CrewRollCallSubject[],
): boolean {
  const { crewAssigned, crewAwaiting, crewNotBackAboard, crewAshore } = crewRollCallCounts(
    checkpoint,
    crew,
  );
  return crewAssigned - crewAshore > 0 && crewAwaiting === 0 && crewNotBackAboard === 0;
}

/**
 * The desk turned this seat away and nobody at the boat has spoken for it since; every head count reads it.
 * Why: `docs/engineering/code-notes/lib-boarding-manifests.md`, "isTurnedAwayOffBoat".
 */
export function isTurnedAwayOffBoat(seat: {
  turnedAway?: boolean | null;
  rollCall?: unknown;
}): boolean {
  return seat.turnedAway === true && !seat.rollCall;
}

/** The desk released this seat as turned away (`turnBookingAway`, H-20261015-who-may-turn-someone), not a no-show. */
export function isTurnedAwaySeat(booking: { status: string; turnedAwayAt: Date | null }): boolean {
  return booking.status === "no_show" && booking.turnedAwayAt !== null;
}

/**
 * "This checkpoint is closed", for the live manifest and the offline copy; crew count too.
 * Why: `docs/engineering/code-notes/lib-boarding-manifests.md`, "rollCallCompleteness".
 */
export function rollCallCompleteness(input: {
  /** Which checkpoint this is — decides what a crew `not_boarded` means. */
  checkpoint: RollCallCheckpoint;
  totalDivers: number;
  /** Booked divers with no result at all at this checkpoint. */
  awaiting: number;
  /** Divers recorded not back aboard after a dive; always 0 at departure, but required so no caller drops it. */
  notBackAboard: number;
  /** The trip's assigned crew *now*, each with their result at this checkpoint. */
  crew: readonly CrewRollCallSubject[];
}): RollCallCompleteness {
  const unaccountedFor = input.awaiting + input.notBackAboard;
  const diversAccountedFor = input.totalDivers > 0 && unaccountedFor === 0;
  const crewCounts = crewRollCallCounts(input.checkpoint, input.crew);
  const { crewAssigned, crewAwaiting, crewNotBackAboard, crewAshore } = crewCounts;
  // Somebody rostered must be aboard: crew recorded ashore carry forward as accounted for, and an
  // all-ashore crew would otherwise close every checkpoint with nobody aboard.
  const crewAboard = crewAssigned - crewAshore;
  const crewAccountedFor = crewIsAccountedFor(input.checkpoint, input.crew);
  const crewReason: CrewIncompleteReason | null =
    crewNotBackAboard > 0
      ? "crew_not_back_aboard"
      : crewAssigned === 0
        ? "crew_none_assigned"
        : crewAwaiting > 0
          ? "crew_awaiting"
          : crewAboard === 0
            ? "crew_none_aboard"
            : null;
  const reason: RollCallIncompleteReason | null =
    input.totalDivers === 0
      ? "no_divers"
      : input.notBackAboard > 0
        ? "divers_not_back_aboard"
        : input.awaiting > 0
          ? "divers_awaiting"
          : crewReason;
  return {
    complete: diversAccountedFor && crewAccountedFor,
    diversAccountedFor,
    crewAccountedFor,
    reason,
    crewReason,
    crewCounts,
  };
}

type MaybeRollCall = Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined;

/** Every teammate's record across the row's teams; an unresolvable teammate is dropped, never an alarm. */
function teammateRollCallsIn(
  teams: ReadonlyArray<ManifestBuddyTeam | null | undefined>,
  byBooking: ReadonlyMap<string, MaybeRollCall>,
  byCrewId: ReadonlyMap<string, MaybeRollCall>,
): MaybeRollCall[] {
  return teams.flatMap((team) =>
    (team?.others ?? []).flatMap((other) =>
      other.kind === "diver"
        ? byBooking.has(other.bookingId)
          ? [byBooking.get(other.bookingId)]
          : []
        : byCrewId.has(other.personId)
          ? [byCrewId.get(other.personId)]
          : [],
    ),
  );
}

/**
 * The teams split at this checkpoint, by team id: a team count, not a count of alerted rows, since
 * one divemaster's flag can span several teams. Attention only; gates nothing.
 */
export function splitBuddyTeamIds(manifest: TripManifest, alert: BuddyAlert): Set<string> {
  const byBooking = new Map<string, MaybeRollCall>(
    manifest.divers.map((diver) => [diver.bookingId, diver.rollCall]),
  );
  const byCrewId = new Map<string, MaybeRollCall>(
    manifest.crew.map((member) => [member.id, member.rollCall]),
  );
  const split = new Set<string>();
  const consider = (team: ManifestBuddyTeam | null | undefined, self: MaybeRollCall) => {
    if (!team) return;
    const mates = teammateRollCallsIn([team], byBooking, byCrewId);
    if (buddyAlertFor(manifest.checkpoint, self, mates) === alert) split.add(team.teamId);
  };
  for (const diver of manifest.divers) consider(diver.buddyTeam, diver.rollCall);
  for (const member of manifest.crew) {
    for (const team of member.buddyTeams ?? []) consider(team, member.rollCall);
  }
  return split;
}

/** The manifest at one checkpoint, or `null` when the trip has no such checkpoint. */
export function manifestAtCheckpoint(
  manifests: readonly TripManifest[],
  checkpoint: string,
): TripManifest | null {
  const plannedDives = manifests[0]?.trip.plannedDives ?? 0;
  if (!isRollCallCheckpoint(checkpoint, plannedDives)) return null;
  return manifests.find((manifest) => manifest.checkpoint === checkpoint) ?? null;
}

/**
 * One pure derivation feeds the screen, print view, and future offline
 * snapshot. It preserves every supplied booking and converts missing safety
 * evidence into a blocking result rather than filtering the person away.
 */
export function buildTripManifest(input: {
  trip: TripManifest["trip"];
  checkpoint?: RollCallCheckpoint;
  crew: ManifestCrewMember[];
  divers: ManifestDiverInput[];
}): TripManifest {
  const checkpoint = input.checkpoint ?? "departure";
  // A teammate missing from the supplied rows is dropped, never counted as unaccounted for.
  const rollCallByBooking = new Map(
    input.divers.map((diver) => [diver.bookingId, diver.rollCall] as const),
  );
  const rollCallByCrewId = new Map(
    input.crew.map((member) => [member.id, member.rollCall] as const),
  );
  const teammateRollCalls = (teams: ReadonlyArray<ManifestBuddyTeam | null | undefined>) =>
    teammateRollCallsIn(teams, rollCallByBooking, rollCallByCrewId);
  const divers = input.divers.map((diver) => ({
    ...diver,
    readiness: diver.readiness ?? unavailableReadiness(),
    rollCall: diver.rollCall,
    buddyAlert: buddyAlertFor(checkpoint, diver.rollCall, teammateRollCalls([diver.buddyTeam])),
    buddyMissing: buddyMissingNamesIn(
      checkpoint,
      diver.rollCall,
      [diver.buddyTeam],
      rollCallByBooking,
      rollCallByCrewId,
    ),
  }));
  const crew = input.crew.map((member) => ({
    ...member,
    buddyAlert: buddyAlertFor(
      checkpoint,
      member.rollCall,
      teammateRollCalls(member.buddyTeams ?? []),
    ),
    buddyMissing: buddyMissingNamesIn(
      checkpoint,
      member.rollCall,
      member.buddyTeams ?? [],
      rollCallByBooking,
      rollCallByCrewId,
    ),
  }));
  // Counts skip a turned-away seat nobody at the boat has answered for; the row stays listed.
  const counted = divers.filter((diver) => !isTurnedAwayOffBoat(diver));
  const awaiting = counted.filter(
    (diver) => !diver.rollCall || (checkpoint === "departure" && diver.rollCall.evidenceConflict),
  ).length;
  const notBackAboard = counted.filter((diver) =>
    isNotBackAboard(checkpoint, diver.rollCall),
  ).length;
  const boarded = counted.filter((diver) => diver.rollCall?.state === "boarded").length;
  const aboardPeople = physicalPeople(
    counted.filter((diver) => diver.rollCall?.state === "boarded"),
    input.crew.filter((member) => member.rollCall?.state === "boarded"),
  );
  const capacity = input.trip.capacity;
  const boatCapacity = input.trip.boatCapacity;
  const summary = {
    totalDivers: counted.length,
    byType: countParticipants(counted),
    ready: counted.filter((diver) => diver.readiness.status === "ready").length,
    blocked: counted.filter((diver) => diver.readiness.status === "blocked").length,
    boarded,
    notBoarded: counted.filter((diver) => diver.rollCall?.state === "not_boarded").length,
    notBackAboard,
    awaiting,
    recountRequired: physicalPeople(
      counted.filter((diver) => diver.recountRequired),
      crew.filter((member) => member.recountRequired),
    ),
    historicalReviewRequired: physicalPeople(
      counted.filter((diver) => diver.historicalReviewRequired),
      crew.filter((member) => member.historicalReviewRequired),
    ),
    unaccountedFor: awaiting + notBackAboard,
    overCapacity: Math.max(0, boarded - capacity),
    // Crew count only when their standing result says aboard.
    overBoatCapacity: boatCapacity === null ? 0 : Math.max(0, aboardPeople - boatCapacity),
    // `!rollCall`: once the boat states a result, the desk's answer is history.
    notHere: counted.filter((diver) => diver.notHere && !diver.rollCall).length,
  };
  return {
    trip: input.trip,
    checkpoint,
    crew,
    completeness: {
      ...rollCallCompleteness({
        checkpoint,
        totalDivers: summary.totalDivers,
        awaiting: summary.awaiting,
        notBackAboard: summary.notBackAboard,
        crew: input.crew,
      }),
      ...(summary.historicalReviewRequired > 0 ? { complete: false } : {}),
    },
    divers,
    summary,
  };
}

/** A diver's roll-call pill as a code; the UI picks the words (`src/i18n/manifest-labels.ts`). */
export type RollCallLabel =
  | "awaiting"
  | "boarded"
  | "not_boarded"
  | "not_boarded_carried"
  | "not_back_aboard";

export function rollCallLabel(
  checkpoint: RollCallCheckpoint,
  rollCall: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): RollCallLabel {
  if (!rollCall) return "awaiting";
  if (rollCall.state === "boarded") return "boarded";
  if (isNotBackAboard(checkpoint, rollCall)) return "not_back_aboard";
  return rollCall.implied ? "not_boarded_carried" : "not_boarded";
}

/**
 * The blocked divers the dock's head count may speak of, never summed: `undecided` (no result, not
 * released) and `aboard` (marked aboard anyway). Not `summary.blocked`, which counts settled divers
 * too. Asked at departure only.
 */
export function blockedAtDock(
  divers: ReadonlyArray<Pick<TripManifest["divers"][number], "readiness" | "rollCall" | "notHere">>,
): { undecided: number; aboard: number } {
  let undecided = 0;
  let aboard = 0;
  for (const diver of divers) {
    if (diver.readiness.status !== "blocked") continue;
    if (!diver.rollCall) {
      if (!diver.notHere) undecided += 1;
    } else if (diver.rollCall.state === "boarded") {
      aboard += 1;
    }
  }
  return { undecided, aboard };
}

/** Physical totals preserve both role records; any missing statement stays independent. */
export function manifestPhysicalCounts(
  manifest: Pick<TripManifest, "divers" | "crew" | "checkpoint">,
) {
  const passengers = manifest.divers.filter((diver) => !isTurnedAwayOffBoat(diver));
  return {
    booked: physicalPeople(passengers, manifest.crew),
    boarded: physicalPeople(
      passengers.filter((diver) => rollCallRowState(manifest.checkpoint, diver.rollCall).boarded),
      manifest.crew.filter(
        (member) => rollCallRowState(manifest.checkpoint, member.rollCall).boarded,
      ),
    ),
  };
}
