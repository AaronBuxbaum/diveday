import type { TripManifest } from "@/lib/boarding/manifest-types";
import {
  isTurnedAwayOffBoat,
  type RollCallCheckpoint,
  rollCallLabel,
} from "@/lib/boarding/manifests";
import { isTurnAwayReason, type TurnAwayReason } from "@/lib/boarding/turn-away";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { countParticipants } from "@/lib/bookings/participant-types";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { type ActivityCode, activityParams } from "@/lib/records/activity";
import type { DepthUnit } from "@/lib/sites/depth-units";
import {
  type BoatChecklistAnswer,
  type BoatPaperRecord,
  type BoatRadioRecord,
  type BoatSafetyNotice,
  boatRadioRecorded,
} from "./boat-safety";
import {
  INCIDENT_EXPORT_HASH_VERSION,
  type IncidentBuddyPairing,
  type IncidentCrewEntry,
  type IncidentExecutedDive,
  type IncidentExportDocument,
  type IncidentLogReport,
  type IncidentRollCallResult,
  type IncidentRosterChangeAction,
  type IncidentRosterEntry,
  type IncidentTimelineEntry,
  type IncidentTurnedAwayEntry,
} from "./incident-export-document";
import {
  certificationEvidence,
  type IncidentDiverEvidenceInput,
  iso,
  isSupersededHold,
  waiverStatus,
} from "./incident-export-evidence";
import { incidentExportContentHash } from "./incident-export-hash";

/**
 * Incident-ready export: one departure's recorded safety evidence, assembled
 * into a single document a shop can hand to authorities or insurers.
 *
 * Why, at length: `docs/engineering/code-notes/lib-safety-incident-export.md`, "IncidentCertificationEvidence".
 */

export type IncidentTimelineEventInput = {
  subjectKind: "diver" | "crew";
  subjectName: string;
  checkpoint: RollCallCheckpoint;
  status: "boarded" | "not_boarded" | "cleared";
  source: "live" | "offline";
  recordedByName: string;
  /** See `IncidentTimelineEntry.note`. */
  note?: string | null;
  occurredAt: Date;
  createdAt: Date;
};

/** One roster act from the shop's activity trail (`roster_change`). */
export type IncidentRosterChangeInput = {
  action: IncidentRosterChangeAction;
  subjectName: string;
  recordedByName: string;
  /** Set only on a `turned_away` line whose category the code knows. */
  reason?: TurnAwayReason;
  occurredAt: Date;
};

/**
 * The activity-trail codes that change who holds a seat on this departure,
 * and what each one did. A no-show is left out on purpose: it changes nothing
 * about who is on the roster, and roll call already records who was aboard.
 */
const ROSTER_CHANGE_BY_CODE = {
  seat_added: "added",
  seat_added_from_trip_link: "added",
  rider_added_at_dock: "added",
  booking_restored: "added",
  booking_removed: "removed",
  seat_self_cancelled: "removed",
  seat_self_refunded: "removed",
  party_seat_self_cancelled: "removed",
  party_seat_self_refunded: "removed",
  seat_moved_away: "moved_away",
  seat_moved_here: "moved_here",
  // Turned away at the desk once the boat was due out frees a seat too.
  booking_turned_away: "turned_away",
  // A crew member put on or taken off the boat once it was due out: the head
  // count is crew as well as divers.
  crew_assigned: "crew_added",
  crew_removed: "crew_removed",
} as const satisfies Partial<Record<ActivityCode, IncidentRosterChangeAction>>;

/** A code that changes who is aboard, which the trail must write with its subject. */
export type RosterChangeCode = keyof typeof ROSTER_CHANGE_BY_CODE;

/** Every code {@link rosterChangeFromActivity} reads, for the query that loads them. */
export const ROSTER_CHANGE_CODES: ActivityCode[] = keysOf(ROSTER_CHANGE_BY_CODE);

/**
 * One activity-trail line as a roster change, or null when it is not one (an
 * erased line among them). Whose seat is the `diver` the line names; a diver
 * cancelling their own seat is named only as the actor, so they are both.
 */
export function rosterChangeFromActivity(row: {
  code: string;
  params: unknown;
  occurredAt: Date;
}): IncidentRosterChangeInput | null {
  // The query hands this only an erased line that named someone by record.
  if (row.code === "redacted") {
    return { action: "erased", subjectName: "", recordedByName: "", occurredAt: row.occurredAt };
  }
  if (!isOneOf(keysOf(ROSTER_CHANGE_BY_CODE), row.code)) return null;
  const action = ROSTER_CHANGE_BY_CODE[row.code];
  const params = activityParams(row.params);
  const recordedByName = params.actor ?? "";
  const reason = action === "turned_away" ? params.reason : undefined;
  return {
    action,
    subjectName: params.diver ?? params.crew ?? recordedByName,
    recordedByName,
    ...(reason !== undefined && isTurnAwayReason(reason) ? { reason } : {}),
    occurredAt: row.occurredAt,
  };
}

export type IncidentExportInput = {
  shop: { name: string; slug: string; timezone: string; depthUnit?: DepthUnit };
  /** Every checkpoint's manifest for the trip, in sailing order (`getTripManifests`). */
  manifests: readonly TripManifest[];
  /** Per-diver held evidence, keyed by booking id. A missing entry states absence. */
  diverEvidence: readonly IncidentDiverEvidenceInput[];
  events: readonly IncidentTimelineEventInput[];
  executedDives?: readonly IncidentExecutedDive[];
  /**
   * The teams standing on this departure, in pairing order
   * (`listTripBuddyTeams`). One entry per team, not per member: the roster
   * prints each diver's *other* members, and the crew section prints the team
   * numbers a crew member is on, so both sides read off the same list and the
   * numbering can never disagree between them.
   *
   * Members whose seat was cancelled are expected to be filtered out by the
   * caller the same way the manifest filters them — this document states the
   * pairing as it stood for the people who were aboard.
   */
  buddyTeams?: readonly IncidentBuddyTeamInput[];
  /** The append-only pairing trail for this departure, oldest first. */
  buddyTeamEvents?: readonly IncidentBuddyTeamEventInput[];
  /**
   * The shop's checklist items, in the shop's own order, with this trip's
   * latest answer for each — `latestPreDepartureChecksForTrip`. Optional and
   * defaults to empty: a shop with no checklist has nothing to print here.
   */
  preDepartureCheck?: ReadonlyArray<{
    label: string;
    check?: { occurredAt: Date; recordedByName: string };
  }>;
  /** `snagsOpenWhenSailed`; absent or empty, the boat sailed with none. */
  sailedWithSnags?: ReadonlyArray<{
    itemLabel: string;
    note: string;
    notedByName: string;
    notedAt: Date;
  }>;
  /**
   * Seat and crew adds, removals and moves on this departure, oldest first,
   * whenever made: the builder keeps those from `rosterCutoff` on.
   */
  rosterChanges?: readonly IncidentRosterChangeInput[];
  /** The departure's reports, oldest first (`listDepartureLogIncidentReports`). */
  incidentReports?: readonly IncidentLogReport[];
  /** The departure-checkpoint snapshot of the boat, when one was taken. */
  boatSafety?: {
    boatId: string;
    boatName: string;
    judgedOn: string;
    capturedAt: Date;
    papers: BoatPaperRecord;
    radio?: BoatRadioRecord;
    notices: readonly BoatSafetyNotice[];
    checklist?: BoatChecklistAnswer | null;
  } | null;
  /** The boat the departure names now, for the swap and absence wording. */
  departureBoatId?: string | null;
  generatedAt: Date;
  generatedByName: string;
};

export type IncidentBuddyTeamInput = {
  teamId: string;
  members: ReadonlyArray<
    | { kind: "diver"; bookingId: string; fullName: string }
    | { kind: "crew"; personId: string; fullName: string }
  >;
  recordedByName: string | null;
  recordedAt: Date | null;
};

export type IncidentBuddyTeamEventInput = {
  teamId: string;
  action: "formed" | "dissolved" | "member_added" | "member_removed";
  memberNames: readonly string[];
  recordedByName: string;
  adultsConfirmed?: boolean;
  occurredAt: Date;
  createdAt: Date;
};

/** One roll-call line per checkpoint — a checkpoint with no result states `awaiting`. */
function rollCallResults(
  manifests: readonly TripManifest[],
  read: (
    manifest: TripManifest,
  ) => { rollCall?: TripManifest["divers"][number]["rollCall"] } | null,
): IncidentRollCallResult[] {
  return manifests.map((manifest) => {
    const rollCall = read(manifest)?.rollCall;
    return {
      checkpoint: manifest.checkpoint,
      label: rollCallLabel(manifest.checkpoint, rollCall),
      occurredAt: rollCall && !rollCall.implied ? rollCall.occurredAt.toISOString() : null,
      recordedByName: rollCall && !rollCall.implied ? rollCall.recordedByName : null,
    };
  });
}

/** Oldest first; `createdAt` breaks an `occurredAt` tie so replays order stably. */
function timelineOrder(
  a: { occurredAt: Date; createdAt: Date },
  b: { occurredAt: Date; createdAt: Date },
): number {
  return (
    a.occurredAt.getTime() - b.occurredAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime()
  );
}

/**
 * Whether the timeline holds a roll-call mark, diver or crew. "No roll-call
 * entries" is said whenever it does not, though seat, crew or buddy lines are
 * listed: those are not a head count.
 */
export function hasRollCallEntries(timeline: readonly IncidentTimelineEntry[]): boolean {
  return timeline.some((entry) => entry.kind === "diver" || entry.kind === "crew");
}

/**
 * **When each diver boarded, for reading their release**: the seat's latest departure roll-call
 * mark. A boat that sailed
 * late had divers sign at the dock after the scheduled start, and the release
 * that stood when the boat left is the one she boarded on. A seat with no
 * departure mark is read at the log's cutoff instead.
 */
export function seatBoardingInstants(
  events: readonly { bookingId: string; checkpoint: string; occurredAt: Date }[],
): Map<string, Date> {
  const boarded = new Map<string, Date>();
  for (const event of events) {
    if (event.checkpoint !== "departure") continue;
    const seen = boarded.get(event.bookingId);
    if (!seen || event.occurredAt.getTime() > seen.getTime()) {
      boarded.set(event.bookingId, event.occurredAt);
    }
  }
  return boarded;
}

/**
 * **From when a seat change is this log's business**: the scheduled start, or
 * the first departure roll-call mark if the boat began loading before it.
 * A seat taken off between a diver's boarding and
 * the start would otherwise leave a boarding on the log and no seat.
 */
export function rosterCutoff(
  trip: { startsAt: Date },
  events: readonly { checkpoint: string; occurredAt: Date }[],
): number {
  return events
    .filter((event) => event.checkpoint === "departure")
    .reduce(
      (earliest, event) => Math.min(earliest, event.occurredAt.getTime()),
      trip.startsAt.getTime(),
    );
}

/** Each team's number on this document, and what the roster and crew sections print of it. */
function numberTeams(teams: readonly IncidentBuddyTeamInput[]) {
  // Teams number from their own list order, 1-based, and every surface on this
  // document reads the number off the same map — so the roster, the crew
  // section, and the timeline can never disagree about which team is which.
  const teamNumberById = new Map(teams.map((team, index) => [team.teamId, index + 1] as const));
  const teamByBooking = new Map<string, IncidentBuddyTeamInput>();
  const teamNumbersByCrewId = new Map<string, number[]>();
  for (const team of teams) {
    for (const member of team.members) {
      if (member.kind === "diver") teamByBooking.set(member.bookingId, team);
      else {
        // Crew carry a *list*: one divemaster leading three groups is on three
        // teams, and this document must print all three.
        const numbers = teamNumbersByCrewId.get(member.personId) ?? [];
        numbers.push(teamNumberById.get(team.teamId) ?? 0);
        teamNumbersByCrewId.set(member.personId, numbers);
      }
    }
  }
  const pairingFor = (bookingId: string): IncidentBuddyPairing | null => {
    const team = teamByBooking.get(bookingId);
    if (!team) return null;
    const others = team.members.filter(
      (member) => member.kind !== "diver" || member.bookingId !== bookingId,
    );
    // A team reduced to this diver alone states nothing: there is no one to
    // name, and printing "Team 03" with an empty list would read as a gap.
    if (others.length === 0) return null;
    return {
      teamNumber: teamNumberById.get(team.teamId) ?? 0,
      members: others.map((member) => ({
        fullName: member.fullName,
        isCrew: member.kind === "crew",
      })),
      pairedByName: team.recordedByName,
      pairedAt: iso(team.recordedAt),
    };
  };
  return { teamNumberById, teamNumbersByCrewId, pairingFor };
}

/** One seat on the roster: a held seat as the seat alone, any other with its evidence. */
function rosterEntry(
  diver: TripManifest["divers"][number],
  {
    manifests,
    evidence,
    buddy,
  }: {
    manifests: readonly TripManifest[];
    evidence: IncidentDiverEvidenceInput | undefined;
    buddy: IncidentBuddyPairing | null;
  },
): IncidentRosterEntry {
  if (diver.identityWithheld) {
    return {
      bookingId: diver.bookingId,
      fullName: diver.fullName,
      identityWithheld: true as const,
      emergencyContactName: null,
      emergencyContactPhone: null,
      buddy,
      rollCall: rollCallResults(
        manifests,
        (manifest) => manifest.divers.find((entry) => entry.bookingId === diver.bookingId) ?? null,
      ),
      certifications: [],
      certificationsStartedAt: null,
      certificationsCapturedAt: null,
      certificationsAtCapture: null,
      // Null, not `not_sent`: the hashed document states no waiver fact
      // about a seat whose waiver read is somebody else's.
      waiver: null,
    };
  }
  return {
    bookingId: diver.bookingId,
    fullName: diver.fullName,
    emergencyContactName: diver.emergencyContactName,
    emergencyContactPhone: diver.emergencyContactPhone,
    buddy,
    rollCall: rollCallResults(
      manifests,
      (manifest) => manifest.divers.find((entry) => entry.bookingId === diver.bookingId) ?? null,
    ),
    // No evidence entry at all reads the same as empty evidence: an
    // explicit "nothing on file", never a crash and never a filtered row.
    certifications: evidence ? certificationEvidence(evidence) : [],
    certificationsStartedAt: evidence?.certificationsStartedAt ?? null,
    certificationsCapturedAt: evidence?.certificationsCapturedAt ?? null,
    certificationsAtCapture: evidence?.certificationsAtCapture ?? null,
    waiver: waiverStatus(
      evidence?.waiver ?? null,
      evidence?.waiverRecordedByName,
      evidence?.waiverMedicalClearedByName,
      evidence?.waiverMedicalClearanceDeclinedByName,
    ),
    ...(isSupersededHold(evidence?.waiver) ? { waiverSupersededHold: true as const } : {}),
  };
}

/** Every recorded act on this departure, oldest first. */
function buildTimeline(
  input: IncidentExportInput,
  departure: TripManifest,
  teamNumberById: ReadonlyMap<string, number>,
): IncidentTimelineEntry[] {
  return [
    ...input.events.map((event) => ({
      entry: {
        kind: event.subjectKind,
        occurredAt: event.occurredAt.toISOString(),
        checkpoint: event.checkpoint,
        subjectName: event.subjectName,
        action: event.status,
        source: event.source,
        recordedByName: event.recordedByName,
        // Omitted rather than carried as null, so the content hash of a
        // departure where nobody wrote anything is what it was before the
        // field existed.
        ...(event.note ? { note: event.note } : {}),
      } satisfies IncidentTimelineEntry,
      occurredAt: event.occurredAt,
      createdAt: event.createdAt,
    })),
    // The pairing trail, interleaved with the head count by time — a pairing
    // changed mid-day sits exactly where it happened relative to the boarding
    // it changed, which is the comparison an investigator makes.
    ...(input.buddyTeamEvents ?? []).map((event) => ({
      entry: {
        kind: "buddy_team" as const,
        occurredAt: event.occurredAt.toISOString(),
        checkpoint: null,
        action: event.action,
        teamNumber: teamNumberById.get(event.teamId) ?? 0,
        memberNames: [...event.memberNames],
        recordedByName: event.recordedByName,
        ...(event.adultsConfirmed ? { adultsConfirmed: true as const } : {}),
      } satisfies IncidentTimelineEntry,
      occurredAt: event.occurredAt,
      createdAt: event.createdAt,
    })),
    // A seat changed once the boat was due out. The input arrives in the
    // trail's own order, and the sort is stable, so a tie keeps it.
    ...(input.rosterChanges ?? [])
      .filter((change) => change.occurredAt.getTime() >= rosterCutoff(departure.trip, input.events))
      .map((change) => ({
        entry: {
          kind: "roster_change" as const,
          occurredAt: change.occurredAt.toISOString(),
          checkpoint: null,
          action: change.action,
          subjectName: change.subjectName,
          recordedByName: change.recordedByName,
          ...(change.reason === undefined ? {} : { reason: change.reason }),
        } satisfies IncidentTimelineEntry,
        occurredAt: change.occurredAt,
        createdAt: change.occurredAt,
      })),
  ]
    .sort(timelineOrder)
    .map(({ entry }) => entry);
}

/**
 * A surface interval is only stated when the dive before it is actually on
 * the log, and only when the two profiles do not overlap.
 *
 * `dives[index - 1]` is the previous *recorded* dive, not the dive numbered
 * one lower, and `listExecutedDives` returns only what staff saved. On a
 * three-tank day where dive 2 was never written up, dive 3's interval was
 * measured from dive 1's exit -- out at 09:40, in at 14:10, "270 minutes" --
 * and rendered into the Surface interval column of a SHA-256-sealed document
 * handed to an investigator or a treating physician, with nothing saying
 * dive 2 was missing. The real interval was much shorter, so the profile
 * read more conservative than the diver's day actually was, which is the one
 * direction a decompression-incident record must never err.
 *
 * `Math.max(0, ...)` had the same shape of problem at the other end: two
 * recorded dives that overlap in time (nothing validates ordering *across*
 * dives) rendered as a measured zero-minute interval rather than as the bad
 * data it is. Null in both cases -- the page already renders "not recorded".
 */
function withSurfaceIntervals(executedDives: readonly IncidentExecutedDive[]) {
  return [...executedDives]
    .sort((a, b) => a.diveNumber - b.diveNumber)
    .map((dive, index, dives) => {
      const previous = dives[index - 1];
      const adjacent = previous?.diveNumber === dive.diveNumber - 1;
      const elapsedMs =
        adjacent && previous?.exitedAt && dive.enteredAt
          ? new Date(dive.enteredAt).getTime() - new Date(previous.exitedAt).getTime()
          : null;
      const surfaceIntervalMinutes =
        elapsedMs !== null && Number.isFinite(elapsedMs) && elapsedMs >= 0
          ? Math.round(elapsedMs / 60_000)
          : null;
      return { ...dive, surfaceIntervalMinutes };
    });
}

/** The boat as it was photographed at departure, or null when nothing was kept. */
function boatSafetySection(input: IncidentExportInput): IncidentExportDocument["boatSafety"] {
  return input.boatSafety
    ? {
        boatName: input.boatSafety.boatName,
        boatChanged: input.boatSafety.boatId !== (input.departureBoatId ?? null),
        judgedOn: input.boatSafety.judgedOn,
        capturedAt: input.boatSafety.capturedAt.toISOString(),
        papers: input.boatSafety.papers,
        ...(boatRadioRecorded(input.boatSafety.radio) && input.boatSafety.radio
          ? { radio: input.boatSafety.radio }
          : {}),
        notices: [...input.boatSafety.notices],
        ...(input.boatSafety.checklist
          ? {
              checklist: {
                itemCount: input.boatSafety.checklist.itemCount,
                unchecked: [...input.boatSafety.checklist.unchecked],
              },
            }
          : {}),
      }
    : null;
}

export function buildIncidentExport(input: IncidentExportInput): IncidentExportDocument {
  const departure = input.manifests[0];
  if (!departure) throw new Error("buildIncidentExport: no departure manifest");
  const evidenceByBooking = new Map(input.diverEvidence.map((entry) => [entry.bookingId, entry]));

  const { teamNumberById, teamNumbersByCrewId, pairingFor } = numberTeams(input.buddyTeams ?? []);

  // Every diver on the departure manifest is on this document — the manifest
  // derivation already refuses to filter anyone away, and so does this.
  //
  // A held seat is on it too, as the seat: named as booked, its roll call and
  // its team, and nothing of the matched person's, whose contact, cards and
  // release are facts about somebody else (the manifest's rule).
  // `identityWithheld` says so, so the page states it rather
  // than printing "no cards on file" or "not sent", which would be wrong facts.
  // A seat the desk turned away is off the boat at a checkpoint where nobody
  // recorded a result for it (`isTurnedAwayOffBoat`). Only one
  // that is off the boat at **every** checkpoint leaves the table: a result
  // anybody at the boat recorded, at any count, is a fact this document keeps.
  const offBoatEverywhere = (bookingId: string) =>
    input.manifests.every((manifest) => {
      const row = manifest.divers.find((entry) => entry.bookingId === bookingId);
      return row !== undefined && isTurnedAwayOffBoat(row);
    });
  const seats = departure.divers.map(withholdHeldSeatParticulars);
  const turnedAway: IncidentTurnedAwayEntry[] = seats
    .filter((diver) => offBoatEverywhere(diver.bookingId))
    .map((diver) => ({
      bookingId: diver.bookingId,
      fullName: diver.fullName,
      reason: diver.turnedAwayReason ?? null,
    }));
  const roster: IncidentRosterEntry[] = seats
    .filter((diver) => !offBoatEverywhere(diver.bookingId))
    .map((diver) =>
      rosterEntry(diver, {
        manifests: input.manifests,
        evidence: evidenceByBooking.get(diver.bookingId),
        buddy: pairingFor(diver.bookingId),
      }),
    );

  const crew: IncidentCrewEntry[] = departure.crew.map((member) => ({
    fullName: member.fullName,
    roles: member.roles,
    currentRatings: member.standingRatings,
    rollCall: rollCallResults(
      input.manifests,
      (manifest) => manifest.crew.find((entry) => entry.id === member.id) ?? null,
    ),
    buddyTeamNumbers: [...(teamNumbersByCrewId.get(member.id) ?? [])].sort((a, b) => a - b),
  }));

  const timeline = buildTimeline(input, departure, teamNumberById);

  const body = {
    meta: {
      shopName: input.shop.name,
      shopSlug: input.shop.slug,
      timezone: input.shop.timezone,
      depthUnit: input.shop.depthUnit ?? "meters",
      tripId: departure.trip.id,
      tripTitle: departure.trip.title,
      tripStartsAt: departure.trip.startsAt.toISOString(),
      tripEndsAt: departure.trip.endsAt.toISOString(),
      plannedDives: departure.trip.plannedDives,
      checkpoints: input.manifests.map((manifest) => manifest.checkpoint),
      generatedAt: input.generatedAt.toISOString(),
      generatedByName: input.generatedByName,
    },
    departureSummary: {
      totalDivers: departure.summary.totalDivers,
      byType: departure.summary.byType ?? countParticipants(departure.divers),
      boarded: departure.summary.boarded,
      notBoarded: departure.summary.notBoarded,
      awaiting: departure.summary.awaiting,
      crewAssigned: departure.crew.length,
    },
    roster,
    turnedAway,
    crew,
    executedDives: withSurfaceIntervals(input.executedDives ?? []),
    preDepartureCheck: (input.preDepartureCheck ?? []).map((item) => ({
      label: item.label,
      checked: item.check !== undefined,
      occurredAt: item.check ? item.check.occurredAt.toISOString() : null,
      recordedByName: item.check?.recordedByName ?? null,
    })),
    sailedWithSnags: (input.sailedWithSnags ?? []).map((snag) => ({
      itemLabel: snag.itemLabel,
      note: snag.note,
      notedByName: snag.notedByName,
      notedAt: snag.notedAt.toISOString(),
    })),
    boatSafety: boatSafetySection(input),
    boatSafetyAbsence: input.boatSafety ? null : input.departureBoatId ? "not_kept" : "no_boat",
    timeline,
    incidentReports: (input.incidentReports ?? []).map((report) => ({ ...report })),
    hashVersion: INCIDENT_EXPORT_HASH_VERSION,
  } satisfies Omit<IncidentExportDocument, "contentHash">;

  return { ...body, contentHash: incidentExportContentHash(body, body.hashVersion) };
}
