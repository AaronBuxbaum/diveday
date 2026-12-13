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

/**
 * The roll-call vocabulary lives in `./roll-call`, and is re-exported here so
 * every existing `@/lib/boarding/manifests` import keeps working. It is split out for a
 * bundling reason, stated in full at the top of that file: `offline-manifests.ts`
 * is compiled into the service worker, and one value import from *this* module
 * drags `readiness.ts` → `waivers.ts` → `node:crypto` into that bundle and
 * fails the build.
 */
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
 * The highest dive number any *currently live* recorded roll-call checkpoint
 * for a trip refers to — 0 when history only ever touched "departure" or
 * there is no history at all. Used to stop a planned-dive-count edit from
 * silently orphaning operational history that already happened (CR-006): a
 * trip cannot be edited down to fewer dives than staff have already recorded
 * a roll call against.
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "maxRecordedDiveNumber".
 */
export function maxRecordedDiveNumber(
  events: readonly {
    bookingId: string;
    checkpoint: string;
    status: string;
    occurredAt: Date;
    createdAt: Date;
    /**
     * The append sequence, when the caller selected it. Optional only because
     * a caller may not join it; one that can supply it always should, because
     * `createdAt` is *transaction* time and two events written in one
     * transaction tie on it exactly — leaving "which came last" to whatever
     * order the heap hands back. Here that decides whether a `cleared` undoes
     * a live result or the live result stands, which is the difference
     * between a dive count that can be shrunk and one that cannot.
     */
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
 * The person is recorded as **ashore**: somebody said they are not aboard, and
 * that statement is the benign kind — a dock-side "never left" or the
 * carried-forward default that follows from it (`carryForwardNotBoarded`), not
 * an after-dive "did not come back" (`isNotBackAboard`).
 *
 * For a crew member this is the fact the count-level attestation has to be
 * reconciled against: a rostered hand the per-person half has already recorded
 * as ashore is **not a body the boat can count aboard**, and demanding that the
 * attestation cover them anyway is what made an honest count unclosable (see
 * `crewRollCallCounts`).
 */
export function isRecordedAshore(
  checkpoint: RollCallCheckpoint,
  rollCall: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): boolean {
  if (rollCall?.evidenceConflict || rollCall?.state !== "not_boarded") return false;
  return !isNotBackAboard(checkpoint, rollCall);
}

/**
 * What a roll-call record means for the row that shows it.
 *
 * **One derivation, four readers.** The diver list, the crew list, the button
 * stack, and the offline manifest each rebuilt these from `rollCall` by hand,
 * and the lines were subtly different in each — which is the shape of the bug
 * that once printed a green-checked "Not boarded ✓" beside a diver who had not
 * come back from dive one (DOM-H3). A row's *own* extras (a diver's readiness
 * fallback, the scroll margin the missing row wears) stay at the call site;
 * what a roll-call record means does not.
 *
 * This lives in `src/lib` rather than beside the manifest components because
 * the fourth reader is `src/features/boarding/offline-manifest/OfflineManifestView.tsx`, and
 * `src/components` may not import from `src/app` (`pnpm check:architecture`).
 * That import boundary is the whole reason the offline surface had its own
 * copy, and the copy had drifted: it painted an *awaiting* diver amber with a
 * ring, where amber means "left ashore" and the ring is reserved for "did not
 * come back" — so on the boat-mode screen every un-called diver wore the alarm
 * that is supposed to distinguish the one who is still in the water.
 */
export type RollCallRowState = {
  /** A human recorded this person aboard here. */
  boarded: boolean;
  /**
   * A result staff recorded at *this* checkpoint, either way round. An implied
   * not-boarded is carried forward from the dock, so it is not one — nothing
   * there is undoable and no note attaches to it.
   */
  recordedNotBoarded: boolean;
  /** Recorded not-boarded, and it means "never left the dock", not "did not come back". */
  explicitNotBoarded: boolean;
  /** Carried forward from the dock rather than said here. */
  impliedNotBoarded: boolean;
  /** After a dive: a human said they did not return to the boat (DOM-H3). */
  notBackAboard: boolean;
  /** Whether a human has said anything about this person *at this checkpoint*. */
  recordedHere: boolean;
};

/**
 * The row tones a *recorded* result can resolve to.
 *
 * Named here, in the layer every surface may import, so the fill map in
 * `src/components/row-tones.ts` can be pinned against it — a tone added there
 * without a meaning here, or dropped here while a surface still asks for it,
 * is then a compile error rather than a row that silently renders unstyled.
 */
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
 * The fill a *recorded* result wears, in the one order every list reads it —
 * a stated "did not come back" outranks everything, then aboard, then the two
 * flavours of ashore. `null` means nothing has been recorded here, and the
 * caller decides what an untouched row looks like (a diver's depends on
 * readiness at the dock; a crew member's never does).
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
 * **Who the buddy alert is about**: the full names of the teammates
 * whose records raise it, across every team the row is on, in team order.
 * Empty when the row has no alert. The words and the first-name rule live in
 * `src/i18n/buddy-labels.ts`; this only answers who, from the same predicate
 * `buddyAlertFor` asks, so the name and the alert cannot disagree. A
 * teammate the caller cannot resolve is dropped like everywhere here.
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
 * The crew half of "who is unaccounted for", from the crew list itself. The
 * same predicates a diver's result goes through, so the live manifest, the
 * dock copy, and every test answer this identically — and so a crew member who
 * did not come back can never read as handled (DOM-H3's rule, applied to the
 * people most reliably in the water).
 *
 * Absence is *awaiting*, never accounted for. That is what makes the offline
 * copy fail closed: a snapshot saved before per-person crew results existed
 * carries no results, so every crew member on it reads as awaiting and the
 * checkpoint stays open there exactly as it does online.
 */
export function crewRollCallCounts(
  checkpoint: RollCallCheckpoint,
  crew: readonly CrewRollCallSubject[],
): CrewRollCallCounts {
  // Named `crew*` rather than `awaiting`/`notBackAboard` so a caller reading
  // one of these next to the diver counts cannot confuse the two.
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
 * **Is every crew member this trip names accounted for at this checkpoint?**
 *
 * The crew half of {@link rollCallCompleteness}, extracted so a second surface
 * cannot answer it differently. The rule is "at least one rostered body
 * aboard, and everybody rostered accounted for" — the reasoning is in that
 * function's docblock, and it is the reasoning that matters here too: a crew
 * recorded ashore at the dock is *accounted for* and carries forward, so a
 * trip whose whole roster was marked not-aboard would otherwise close every
 * checkpoint with nobody aboard.
 *
 * **The evening reads this too** (ADR 20260904-reef-all-the-way-down, slice 16h).
 * `assembleEveningClose` used to reach "all boats are home"
 * from the absence of a `listRollCallGaps` row, and those rows count only crew
 * who already have a result — so a shop that has never tapped a crew roll call
 * could never raise a crew gap, the shop home said every boat was home, and
 * the same boat's manifest said `crew_awaiting`. Both surfaces call this now,
 * so the home and the manifest cannot drift again.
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
 * **The desk turned this seat away and nobody at the boat has spoken for it
 * since**: the one predicate every head count reads, so the
 * manifest, the checkpoint warning, the departure log, Today and the dock copy
 * cannot disagree about it again.
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "isTurnedAwayOffBoat".
 */
export function isTurnedAwayOffBoat(seat: {
  turnedAway?: boolean | null;
  rollCall?: unknown;
}): boolean {
  return seat.turnedAway === true && !seat.rollCall;
}

/**
 * The booking half of a turn-away: the desk released this seat and recorded
 * that it turned the diver away (`turnBookingAway`, H-20261015-who-may-turn-someone), rather than that
 * they never arrived. Read by every loader that sets `turnedAway`, and by the
 * ones that drop such a seat from a count with no roll call in hand.
 */
export function isTurnedAwaySeat(booking: { status: string; turnedAwayAt: Date | null }): boolean {
  return booking.status === "no_show" && booking.turnedAwayAt !== null;
}

/**
 * The single definition of "this checkpoint is closed", shared by the live
 * manifest and the offline copy. It used to be written twice, inline, at the UI
 * layer (`manifest/page.tsx` and `OfflineManifestView.tsx`), as
 * `totalDivers > 0 && awaiting === 0` — divers only. Crew are the people most
 * reliably in the water and were not part of it, so a boat could read "roll call
 * complete" with a divemaster still down.
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "rollCallCompleteness".
 */
export function rollCallCompleteness(input: {
  /** Which checkpoint this is — decides what a crew `not_boarded` means. */
  checkpoint: RollCallCheckpoint;
  totalDivers: number;
  /** Booked divers with no result at all at this checkpoint. */
  awaiting: number;
  /**
   * Divers a human explicitly recorded as not back aboard *after a dive*
   * (`isNotBackAboard`). Structurally always 0 at departure — pass it anyway,
   * so no caller can quietly omit the half that means somebody is in the water.
   */
  notBackAboard: number;
  /** The trip's assigned crew *now*, each with their result at this checkpoint. */
  crew: readonly CrewRollCallSubject[];
}): RollCallCompleteness {
  const unaccountedFor = input.awaiting + input.notBackAboard;
  const diversAccountedFor = input.totalDivers > 0 && unaccountedFor === 0;
  const crewCounts = crewRollCallCounts(input.checkpoint, input.crew);
  const { crewAssigned, crewAwaiting, crewNotBackAboard, crewAshore } = crewCounts;
  // Somebody rostered has to actually be on the boat. `crewAssigned > 0` alone
  // was not enough: a crew recorded ashore at the dock is *accounted for* and
  // carries forward, so a trip whose whole crew was marked not-aboard closed
  // every checkpoint with nobody aboard and printed "everyone's accounted for"
  // over a boat that had sailed with divers on it (dive-domain review
  // 20260804). Under the retired attestation this state still cost a human
  // saying "0 aboard" out loud; dropping the count must not make it free.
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

/**
 * Every teammate's roll-call record, across however many teams a row is on.
 *
 * A teammate the caller cannot resolve is **dropped, not counted as
 * unaccounted for** — a stale reference is a bug in the assembly, and a bug
 * must not manufacture an alarm about a person nobody can name.
 */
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
 * The teams that are split at this checkpoint, by team id.
 *
 * A **team** count, not a count of rows wearing an alert: a team of four with
 * three back and one not puts the alert on three rows, and "3 teams are split"
 * would be a lie told by counting. It is also why this cannot be derived from
 * a crew member's `buddyAlert` alone — one divemaster leads several teams and
 * carries one flag between them, so the flag says *a* team of theirs split, not
 * which.
 *
 * Attention state only, like the alert it reads: nothing here gates anything.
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

/**
 * The manifest at one roll-call checkpoint, or `null` when the trip has no
 * such checkpoint (an `after_dive_3` on a two-dive boat, or junk from a URL).
 * The one rule for "which checkpoint is this", shared by `getTripManifest`
 * and the manifest page, which already holds every checkpoint's manifest.
 */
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
  // A buddy alert reads every *teammate's* record, so it needs the whole
  // roster — divers and crew — in hand. Defensive on the lookup: a teammate
  // pointing at somebody who is not among the supplied rows (a caller bug, or
  // a roster that changed between reads) is dropped rather than counted as
  // unaccounted for, so a stale reference can never fabricate an alert.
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
  // Every count below reads the people the boat counts: every row but a seat
  // the desk turned away that nobody at the boat has answered for
  // (`isTurnedAwayOffBoat`). The row itself stays on the list.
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
    // Every passenger type holds a seat. Crew are only counted when their
    // standing result at this checkpoint says they are aboard.
    overBoatCapacity: boatCapacity === null ? 0 : Math.max(0, aboardPeople - boatCapacity),
    // `!rollCall` is what keeps this disjoint from every other entry: the
    // moment anybody at the boat states a result — boarded, which takes the
    // released seat back, or not boarded — that result is the row's answer and
    // the desk's is history.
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

/**
 * What a diver's roll-call pill says at this checkpoint — as a **code**, not a
 * sentence: `src/lib` hands back the state and the UI picks the words
 * (`rollCallLabelText`, src/i18n/manifest-labels.ts). This used to return
 * hard-coded English and take no checkpoint at all, which is why an after-dive
 * "did not return to the boat" rendered as "Not boarded" — and, on the button
 * beside it, as a green-checked "Not boarded ✓" — on both the live and the
 * offline manifest.
 */
export type RollCallLabel =
  | "awaiting"
  | "boarded"
  | "not_boarded"
  | "not_boarded_carried"
  | "not_back_aboard";

export function rollCallLabel(
  checkpoint: RollCallCheckpoint,
  // Only the state and the carried-forward flag decide the word, so the offline
  // copy — whose `occurredAt` is an ISO string, not a Date — resolves through
  // this same function rather than keeping a second word list of its own.
  rollCall: Pick<RollCallRecord, "state" | "implied" | "evidenceConflict"> | undefined,
): RollCallLabel {
  if (!rollCall) return "awaiting";
  if (rollCall.state === "boarded") return "boarded";
  if (isNotBackAboard(checkpoint, rollCall)) return "not_back_aboard";
  return rollCall.implied ? "not_boarded_carried" : "not_boarded";
}

/**
 * **The blocked divers the dock's head count may speak of**, split in two and never summed.
 *
 * - `undecided`: readiness blocked, no roll-call result at this checkpoint, and
 *   not released by the desk as not here.
 * - `aboard`: readiness blocked and marked aboard anyway. Nothing on the
 *   boarding path refuses that tap, so it is the louder fact.
 *
 * Not `summary.blocked`, which is the roster's readiness: a blocked diver the
 * crew left ashore, or whose seat the desk released, is settled and is outside
 * the count's own total, so counting them read "5 of 5 aboard, 3 blocked" over
 * a boat with nobody blocked aboard (dive-domain review of that change). The
 * caller asks this at the departure checkpoint only; after a dive, blocked
 * gates nothing.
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
