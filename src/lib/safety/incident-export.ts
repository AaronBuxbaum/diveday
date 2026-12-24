import { createHash } from "node:crypto";
import type { Certification, NitroxCertification, SpecialtyCertification } from "@/db/schema";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import {
  isTurnedAwayOffBoat,
  type RollCallCheckpoint,
  rollCallLabel,
} from "@/lib/boarding/manifests";
import { isUnsightedSelfDeclaration } from "@/lib/boarding/readiness";
import { isTurnAwayReason, type TurnAwayReason } from "@/lib/boarding/turn-away";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { countParticipants } from "@/lib/bookings/participant-types";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { type ActivityCode, activityParams } from "@/lib/records/activity";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { isUnclearedReferral, type WaiverStateFields, waiverStanding } from "@/lib/waivers/waivers";
import {
  type BoatChecklistAnswer,
  type BoatPaperRecord,
  type BoatRadioRecord,
  type BoatSafetyNotice,
  boatRadioRecorded,
} from "./boat-safety";
import {
  INCIDENT_EXPORT_HASH_VERSION,
  INCIDENT_WAIVER_CODES,
  type IncidentBuddyPairing,
  type IncidentCertificationEvidence,
  type IncidentCrewEntry,
  type IncidentExecutedDive,
  type IncidentExportDocument,
  type IncidentExportHashVersion,
  type IncidentLogReport,
  type IncidentRollCallResult,
  type IncidentRosterChangeAction,
  type IncidentRosterEntry,
  type IncidentTimelineEntry,
  type IncidentTurnedAwayEntry,
  type IncidentWaiverStatus,
} from "./incident-export-document";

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

type IncidentDiverEvidenceInput = {
  bookingId: string;
  certificationsStartedAt?: string | null;
  certificationsCapturedAt?: string | null;
  certificationsAtCapture?: IncidentCertificationEvidence[] | null;
  certifications: readonly (Certification & { reviewedByName?: string | null })[];
  specialtyCertifications: readonly (SpecialtyCertification & { reviewedByName?: string | null })[];
  nitroxCertifications: readonly (NitroxCertification & { reviewedByName?: string | null })[];
  /** The governing record after the sign-once rule (`effectiveWaiverForBooking`), or null. */
  waiver: WaiverStateFields | null;
  /** The staff member who attested the governing paper waiver, if any. */
  waiverRecordedByName?: string | null;
  /** The staff member who recorded a physician's clearance on the governing record, if any. */
  waiverMedicalClearedByName?: string | null;
  /** The staff member who recorded a physician's refusal on it, if any. */
  waiverMedicalClearanceDeclinedByName?: string | null;
};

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

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function certificationEvidence(input: IncidentDiverEvidenceInput): IncidentCertificationEvidence[] {
  return [
    ...input.certifications.map((card) => ({
      kind: "level" as const,
      agency: card.agency,
      level: card.level,
      specialty: null,
      identifier: card.identifier,
      status: card.status,
      reviewedAt: iso(card.reviewedAt),
      reviewedByName: card.reviewedByName ?? null,
      imported: card.importedAt !== null,
      selfDeclared: isUnsightedSelfDeclaration(card),
    })),
    ...input.specialtyCertifications.map((card) => ({
      kind: "specialty" as const,
      agency: card.agency,
      level: null,
      specialty: card.specialty,
      identifier: card.identifier,
      status: card.status,
      reviewedAt: iso(card.reviewedAt),
      reviewedByName: card.reviewedByName ?? null,
      imported: card.importedAt !== null,
      // A Deep claim typed on /ready is as much a claim as a typed rung.
      selfDeclared: isUnsightedSelfDeclaration(card),
    })),
    ...input.nitroxCertifications.map((card) => ({
      kind: "nitrox" as const,
      agency: card.agency,
      level: null,
      specialty: null,
      identifier: card.identifier,
      status: card.status,
      reviewedAt: iso(card.reviewedAt),
      reviewedByName: card.reviewedByName ?? null,
      imported: card.importedAt !== null,
      selfDeclared: isUnsightedSelfDeclaration(card),
    })),
  ];
}

function waiverStatus(
  record: WaiverStateFields | null,
  recordedByName: string | null | undefined,
  medicalClearedByName: string | null | undefined,
  medicalClearanceDeclinedByName: string | null | undefined,
): IncidentWaiverStatus {
  // The same fail-closed derivation readiness uses. A record parked in medical
  // review reads `medical_review` — a status, never the answers behind it.
  //
  // Defense in depth on supersession: the db layer already resolves the
  // governing record through `effectiveWaiverForBooking`, which never returns
  // a superseded completion — but if a caller ever hands one in anyway, it is
  // a signature that no longer stands and must read as the stated absence, not
  // as signed evidence on a document handed to an insurer.
  //
  // A superseded referral no physician cleared is not that: superseding moved
  // the hold off a seat and answered nothing, so it still governs (a retired
  // refusal) and prints as the hold, with its evidence.
  const state =
    record?.supersededAt && !isUnclearedReferral(record)
      ? "not_sent"
      : INCIDENT_WAIVER_CODES[waiverStanding(record)];
  if (!record || state === "not_sent") return NOT_SENT_WAIVER;
  return {
    state,
    signedAt: iso(record.signedAt ?? record.completedAt),
    templateTitle: record.templateTitle,
    templateVersion: record.templateVersion,
    signatureMethod: record.signatureMethod,
    recordedByName:
      record.signatureMethod === "in_person_attested" ? (recordedByName ?? null) : null,
    medicalClearedAt: iso(record.medicalClearedAt),
    medicalClearedByName: record.medicalClearedAt ? (medicalClearedByName ?? null) : null,
    medicalClearanceDeclinedAt: iso(record.medicalClearanceDeclinedAt),
    medicalClearanceDeclinedByName: record.medicalClearanceDeclinedAt
      ? (medicalClearanceDeclinedByName ?? null)
      : null,
    // Keyed off *either* answer, so a refusal prints its evidence. Narrowing
    // these to `medicalClearedAt` would have left the packet stating "not
    // cleared" with no date, no clinician and no document beside it.
    medicalClearanceEvaluatedOn: answered(record)
      ? (record.medicalClearanceEvaluatedOn ?? null)
      : null,
    medicalClearancePhysicianName: answered(record)
      ? (record.medicalClearancePhysicianName ?? null)
      : null,
    medicalClearanceDocumentOnFile: Boolean(answered(record) && record.medicalClearanceDocumentUrl),
  };
}

/** The stated absence: no waiver stands for this seat. */
const NOT_SENT_WAIVER: IncidentWaiverStatus = {
  state: "not_sent",
  signedAt: null,
  templateTitle: null,
  templateVersion: null,
  signatureMethod: null,
  recordedByName: null,
  medicalClearedAt: null,
  medicalClearedByName: null,
  medicalClearanceDeclinedAt: null,
  medicalClearanceDeclinedByName: null,
  medicalClearanceEvaluatedOn: null,
  medicalClearancePhysicianName: null,
  medicalClearanceDocumentOnFile: false,
};

/** A superseded referral no physician cleared: what versions 1 to 3 printed as `not_sent`. */
function isSupersededHold(record: WaiverStateFields | null | undefined): boolean {
  return record?.supersededAt ? isUnclearedReferral(record) : false;
}

/** A physician answered this record, either way. The evidence columns hang off this, not off the verdict. */
function answered(record: WaiverStateFields): boolean {
  return Boolean(record.medicalClearedAt || record.medicalClearanceDeclinedAt);
}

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

// length-ok: over the limit when the rule was set
export function buildIncidentExport(input: IncidentExportInput): IncidentExportDocument {
  const departure = input.manifests[0];
  if (!departure) throw new Error("buildIncidentExport: no departure manifest");
  const evidenceByBooking = new Map(input.diverEvidence.map((entry) => [entry.bookingId, entry]));

  // Teams number from their own list order, 1-based, and every surface on this
  // document reads the number off the same map — so the roster, the crew
  // section, and the timeline can never disagree about which team is which.
  const teams = input.buddyTeams ?? [];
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
    .map((diver) => {
      if (diver.identityWithheld) {
        return {
          bookingId: diver.bookingId,
          fullName: diver.fullName,
          identityWithheld: true as const,
          emergencyContactName: null,
          emergencyContactPhone: null,
          buddy: pairingFor(diver.bookingId),
          rollCall: rollCallResults(
            input.manifests,
            (manifest) =>
              manifest.divers.find((entry) => entry.bookingId === diver.bookingId) ?? null,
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
      const evidence = evidenceByBooking.get(diver.bookingId);
      return {
        bookingId: diver.bookingId,
        fullName: diver.fullName,
        emergencyContactName: diver.emergencyContactName,
        emergencyContactPhone: diver.emergencyContactPhone,
        buddy: pairingFor(diver.bookingId),
        rollCall: rollCallResults(
          input.manifests,
          (manifest) =>
            manifest.divers.find((entry) => entry.bookingId === diver.bookingId) ?? null,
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
    });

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

  const timeline: IncidentTimelineEntry[] = [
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
  const executedDives = [...(input.executedDives ?? [])]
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
    executedDives,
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
    boatSafety: input.boatSafety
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
      : null,
    boatSafetyAbsence: input.boatSafety ? null : input.departureBoatId ? "not_kept" : "no_boat",
    timeline,
    incidentReports: (input.incidentReports ?? []).map((report) => ({ ...report })),
    hashVersion: INCIDENT_EXPORT_HASH_VERSION,
  } satisfies Omit<IncidentExportDocument, "contentHash">;

  return { ...body, contentHash: incidentExportContentHash(body, body.hashVersion) };
}

/** The document's header without the two facts version 2 prints and does not seal. */
function unsealedMeta<T extends { generatedAt: string; generatedByName: string }>(
  meta: T,
): Omit<T, "generatedAt" | "generatedByName"> {
  const { generatedAt: _at, generatedByName: _by, ...rest } = meta;
  return rest;
}

/**
 * Whether a log holds anything no version-1 code could seal (ADR
 * 20261016-departure-log-code-v2): a seat or crew line from when the boat was
 * due out, an incident report, a seat turned away at the desk, or a
 * timeline line later than the log says it was made, which only a backdated
 * `generatedAt` produces.
 */
function holdsVersion2Facts(
  body: Pick<IncidentExportDocument, "meta" | "timeline" | "turnedAway"> &
    Partial<Pick<IncidentExportDocument, "incidentReports">>,
): boolean {
  const madeAt = Date.parse(body.meta.generatedAt);
  return (
    (body.incidentReports ?? []).length > 0 ||
    body.turnedAway.length > 0 ||
    body.timeline.some(
      (entry) => entry.kind === "roster_change" || Date.parse(entry.occurredAt) > madeAt,
    )
  );
}

/**
 * SHA-256 over the document's canonical JSON — the facts, not the rendered
 * words, so the same records hash identically in every locale. Field order is
 * fixed by construction above (`JSON.stringify` preserves insertion order),
 * which is what makes the hash reproducible.
 *
 * Why, at length: `docs/engineering/code-notes/lib-safety-incident-export.md`, "incidentExportContentHash".
 */
export function incidentExportContentHash(
  body: Omit<IncidentExportDocument, "contentHash" | "incidentReports" | "hashVersion"> &
    Partial<Pick<IncidentExportDocument, "incidentReports">>,
  version: IncidentExportHashVersion = INCIDENT_EXPORT_HASH_VERSION,
): string {
  if (version < 3 && body.roster.some((entry) => entry.certificationsAtCapture != null)) {
    throw new Error("A log with boarding certification evidence has no earlier integrity code.");
  }
  const { tripId: _tripId, shopSlug: _shopSlug, ...meta } = body.meta;
  const facts = {
    meta: version === 1 ? meta : unsealedMeta(meta),
    departureSummary: body.departureSummary,
    roster: body.roster.map((row) => {
      const {
        bookingId: _bookingId,
        waiverSupersededHold,
        certificationsStartedAt,
        certificationsCapturedAt,
        certificationsAtCapture,
        ...current
      } = row;
      // Versions 1 to 3 printed a retired refusal's seat as the absence. The
      // flag is not sealed, so it rewrites only a seat that prints a hold.
      const printsHold =
        current.waiver?.state === "medical_review" ||
        current.waiver?.state === "medical_not_cleared";
      const entry =
        version < 4 && waiverSupersededHold && printsHold
          ? { ...current, waiver: NOT_SENT_WAIVER }
          : current;
      if (version < 3) return entry;
      const { certifications: _currentCards, ...historical } = entry;
      return {
        ...historical,
        certificationsStartedAt,
        certificationsCapturedAt,
        certificationsAtCapture,
      };
    }),
    // Only when there is one, like the snags below.
    ...(body.turnedAway.length > 0
      ? { turnedAway: body.turnedAway.map(({ bookingId: _bookingId, ...entry }) => entry) }
      : {}),
    crew: body.crew.map(({ currentRatings: _currentRatings, ...entry }) => entry),
    executedDives: body.executedDives,
    preDepartureCheck: body.preDepartureCheck,
    // Only when there is one: an empty list leaves every earlier hash as it was.
    ...(body.sailedWithSnags.length > 0 ? { sailedWithSnags: body.sailedWithSnags } : {}),
    // Only when one was taken, so a log printed before snapshots existed (or
    // for a departure with none) keeps the code it was printed with.
    ...(body.boatSafety ? { boatSafety: body.boatSafety } : {}),
  };
  if (version === 1) {
    if (holdsVersion2Facts(body)) {
      throw new Error("A log holding what version 2 added has no version 1 code.");
    }
    const timeline = body.timeline.filter((entry) => entry.kind !== "roster_change");
    return createHash("sha256")
      .update(JSON.stringify({ ...facts, timeline }))
      .digest("hex");
  }
  return createHash("sha256")
    .update(
      JSON.stringify({
        hashVersion: version,
        ...facts,
        timeline: body.timeline,
        incidentReports: (body.incidentReports ?? []).map(
          ({ reportId: _reportId, ...report }) => report,
        ),
      }),
    )
    .digest("hex");
}
