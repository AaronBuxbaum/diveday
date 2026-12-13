import type { RollCallCheckpoint, RollCallLabel } from "@/lib/boarding/manifests";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import type { ParticipantCounts } from "@/lib/bookings/participant-types";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { type RecordWaiverStanding, waiverStanding } from "@/lib/waivers/waivers";
import type {
  BoatChecklistAnswer,
  BoatPaperRecord,
  BoatRadioRecord,
  BoatSafetyNotice,
} from "./boat-safety";
import type { IncidentKind, IncidentSeverity } from "./incident-reports";

export type IncidentCertificationEvidence = {
  kind: "level" | "specialty" | "nitrox";
  /** Agency code (`certification_agency` enum) — the UI maps it to a word. */
  agency: string;
  /** Ladder level code for `kind: "level"`, null otherwise. */
  level: string | null;
  /** Specialty code for `kind: "specialty"`, null otherwise. */
  specialty: string | null;
  /**
   * The card number **as the shop holds it**. Null on a self-declared card: the
   * diver named a level on a public form and nobody has seen anything
   * (`selfDeclared` below). A number the diver typed about themselves lives in
   * a different column and is deliberately not carried here — this document is
   * read by an investigator, and a claim in the position of evidence is the one
   * mistake it must never make.
   */
  identifier: string | null;
  /** Stored card status verbatim (`pending` | `verified`) — never upgraded. */
  status: string;
  /** When staff last reviewed/confirmed the card, if they have. */
  reviewedAt: string | null;
  /** The staffer who made that review, null for older or imported evidence. */
  reviewedByName: string | null;
  /**
   * The card arrived via the contact importer and was never sighted here (ADR
   * 20260724-import-verified-cards). Must render distinctly — an imported card
   * is a prior system's evidence, not a card this shop checked.
   */
  imported: boolean;
  /**
   * **The diver said so; nobody checked.** The card came from one of the three
   * public forms where a diver may name their own level — the deal list, a
   * trip's wait list, or the booking form (FU-20260813, ADR
   * 20260820-attested-at-booking-verified-at-boarding). It is the weakest thing in this file and has
   * to read that way — an investigator must never mistake it for a card the
   * shop sighted. True only while it is still unsighted: a self-declaration a
   * staffer later verified off the real card is a sighting, and reads as one.
   */
  selfDeclared: boolean;
};

/**
 * **The waiver words this sealed document prints**. They are part
 * of the content hash, so a log printed last season must hash the same today:
 * the document keeps its own frozen codes, and each is read from the one
 * standing ({@link waiverStanding}) through {@link INCIDENT_WAIVER_CODES} rather
 * than derived a second time.
 */
type IncidentWaiverState =
  | "not_sent"
  | "awaiting_signature"
  | "complete"
  | "medical_review"
  | "medical_not_cleared";

export const INCIDENT_WAIVER_CODES: Record<RecordWaiverStanding, IncidentWaiverState> = {
  none: "not_sent",
  awaiting_signature: "awaiting_signature",
  signed: "complete",
  medical_review: "medical_review",
  medical_not_cleared: "medical_not_cleared",
};

export type IncidentWaiverStatus = {
  /**
   * The governing record's state after the sign-once rule — the same
   * `effectiveWaiverForBooking` resolution every readiness surface uses, so
   * this document can never call signed what the boarding gate called
   * missing. A superseded signature or an absent record reads `not_sent`:
   * a stated absence, never a blank and never a stale "signed". A superseded
   * referral no physician cleared (a retired refusal) still governs, and
   * prints as the hold it is.
   */
  state: IncidentWaiverState;
  signedAt: string | null;
  templateTitle: string | null;
  templateVersion: number | null;
  /**
   * How the signature was recorded, verbatim (`in_person_attested`,
   * `in_person_attested_namesake`, `imported`, null for the diver's own digital
   * completion). Imported acceptances must render distinctly (ADR
   * 20260724-import-waiver-acceptance).
   */
  signatureMethod: string | null;
  /**
   * The accountable staff member on a paper attestation. This is deliberately
   * absent for a diver's own digital signature and prior-system import: the
   * log names a staff member only when the shop itself attested a paper record.
   */
  recordedByName: string | null;
  /**
   * When a physician's evaluation was recorded against a referral, and who
   * recorded it.
   *
   * The strongest statement this document ever makes about a diver's fitness,
   * and the only one that involves a clinician — a questionnaire referred them,
   * somebody qualified said yes, and a named staff member put that on the
   * record. So the log states it as its own fact rather than letting a cleared
   * diver read identically to one the form never flagged. Null on every record
   * that was never held, which is nearly all of them.
   */
  medicalClearedAt: string | null;
  medicalClearedByName: string | null;
  /**
   * **When a physician's evaluation came back negative, and who recorded that**.
   *
   * The mirror of the two fields above, and on a document handed to an insurer
   * it is the one that matters most: a shop that recorded "not cleared" and
   * kept the diver ashore has the strongest possible evidence it acted on the
   * evaluation, and a shop where this is set on a diver who then boarded has a
   * problem the packet must not hide. Only ever set with `medicalClearedAt`
   * null — the two are mutually exclusive by check constraint.
   */
  medicalClearanceDeclinedAt: string | null;
  medicalClearanceDeclinedByName: string | null;
  /**
   * The day printed on the physician's evaluation, which is not the day it was
   * recorded. Carried for either answer: a refusal is evidenced exactly as a
   * clearance is, and dating one and not the other would make the negative
   * finding the weaker record of the two.
   */
  medicalClearanceEvaluatedOn: string | null;
  medicalClearancePhysicianName: string | null;
  /** Whether the evaluation itself is stored, which a claims reader will ask. */
  medicalClearanceDocumentOnFile: boolean;
};

export type IncidentRollCallResult = {
  checkpoint: RollCallCheckpoint;
  /** The same label the live manifest shows (`rollCallLabel`) — `awaiting` is a stated absence. */
  label: RollCallLabel;
  occurredAt: string | null;
  recordedByName: string | null;
};

/**
 * One diver's side of a recorded buddy pairing, as the document prints it.
 *
 * `teamNumber` exists so the pairing is *readable* on paper. Roster order is
 * booking-creation order, so a team's members land wherever they were booked —
 * often pages apart on a full boat. Without a team number, checking "did
 * everyone on this team come back?" is a manual name-chase across a page
 * break, which is precisely the comparison this document leaves to the reader
 * instead of computing a verdict. Numbering is stable: `listTripBuddyTeams`
 * orders by the team's formation instant, then by its members' names in their
 * own display order, then by `pairId` as a last resort — so the same records
 * always number the same way and the integrity code stays reproducible. It
 * used to fall through to `pairId`, a writer-minted uuid that made "Team 1" a
 * coin flip per database, and the formation instant used to come
 * off whichever member row sorted first, which a later addition could win.
 */
export type IncidentBuddyPairing = {
  /** 1-based, in pairing order — printed as "Team 03". */
  teamNumber: number;
  /**
   * Everyone else on the team, in display order — a **list**, because a team
   * is two or more (ADR 20260804-buddy-teams).
   *
   * `isCrew` is the distinction this document exists to preserve: a diver
   * deliberately placed with a divemaster used to print identically to a diver
   * nobody paired, because crew hold no booking and the old model could not
   * record them. On the one page where "accompanied" and "unaccompanied" must
   * not read the same, they now don't.
   */
  members: Array<{ fullName: string; isCrew: boolean }>;
  /** The staff member who made the call; a pairing is never anonymous. */
  pairedByName: string | null;
  /** When the pairing was recorded — at the dock, or after the fact. */
  pairedAt: string | null;
};

export type IncidentRosterEntry = {
  bookingId: string;
  /** As booked, on a held seat (`identityWithheld`). */
  fullName: string;
  /**
   * A held seat (`identity_unconfirmed`): the contact,
   * certifications and waiver below are deliberately empty because they
   * would be the matched person's, and the page says so in words. Absent on
   * every other row, so their content hash is unchanged.
   */
  identityWithheld?: true;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /**
   * The buddy team staff put this diver on for this departure
   * (ADR 20260804-buddy-teams). A **recorded decision**, not a derived one:
   * who dived with whom is exactly the question an investigator asks first,
   * and it is a fact the shop entered, so it belongs on this document — with
   * its recorder and timestamp, like every other fact here.
   *
   * Why, at length: `docs/engineering/code-notes/lib-safety-incident-export.md`, "buddy".
   */
  buddy: IncidentBuddyPairing | null;
  /** One row per checkpoint, in sailing order — never omitted when unrecorded. */
  rollCall: IncidentRollCallResult[];
  /** Cards as they stand now, separately labeled and outside the version-3 integrity code. */
  certifications: IncidentCertificationEvidence[];
  /** Null means no capture is available; an empty array means no cards were captured. */
  certificationsStartedAt: string | null;
  certificationsCapturedAt: string | null;
  certificationsAtCapture: IncidentCertificationEvidence[] | null;
  /** Null only on a held seat (`identityWithheld`): withheld, never a stated absence. */
  waiver: IncidentWaiverStatus | null;
  /**
   * The governing record is a superseded referral no physician cleared, a
   * retired refusal most often. Logs sealed under versions 1 to
   * 3 printed such a seat `not_sent`, so those recipes hash it that way;
   * never printed and never sealed. Absent on every other row.
   */
  waiverSupersededHold?: true;
};

/** One seat the desk turned away (`IncidentExportDocument.turnedAway`). */
export type IncidentTurnedAwayEntry = {
  bookingId: string;
  /** A held seat by the name it was booked as, as on the roster. */
  fullName: string;
  reason: TurnAwayReason | null;
};

export type IncidentCrewEntry = {
  fullName: string;
  /** Role codes as the roster holds them (effectiveCrewRoles). */
  roles: string[];
  /**
   * The professional ratings this person holds **when the export is made**
   * that the job in `roles` does not already say (`standingRatingsBesideJob`). Not the ratings held
   * on the day: DiveDay keeps no history of
   * a person's roles, so somebody promoted since the dive prints their new
   * rung here. Empty when there is nothing to add.
   *
   * **Outside the integrity code** (`incidentExportContentHash`): a later
   * promotion is not a change to the day's records, and must not make an
   * earlier printout stop matching a fresh export of them.
   */
  currentRatings: string[];
  rollCall: IncidentRollCallResult[];
  /**
   * The teams this crew member was recorded on, by number — plural, because one
   * divemaster commonly leads several groups on one boat
   * (ADR 20260804-buddy-teams). Empty means none was recorded; the page states
   * that in words like it does for a diver.
   */
  buddyTeamNumbers: number[];
};

export type IncidentExecutedDive = {
  diveNumber: number;
  actualSiteName: string | null;
  enteredAt: string | null;
  exitedAt: string | null;
  maxDepthMeters: number | null;
  observedConditions: Record<string, unknown> | null;
  notRecorded: string[];
  recordedByName: string | null;
  /** Derived from the previous dive's exit and this dive's entry. */
  surfaceIntervalMinutes?: number | null;
};

/** One line of the shop's own pre-departure safety checklist, and its answer. */
export type IncidentPreDepartureCheckEntry = {
  label: string;
  checked: boolean;
  occurredAt: string | null;
  recordedByName: string | null;
};

/**
 * A boat snag open when the departure sailed: not fixed before its start, and
 * written by this crew or carried from before it (`snagsOpenWhenSailed`).
 */
export type IncidentSailedSnagEntry = {
  itemLabel: string;
  note: string;
  notedByName: string;
  notedAt: string;
};

/**
 * **The boat's papers and kit notices as they stood at the departure
 * checkpoint**: the last snapshot written before the boat sailed
 * (`departure_boat_safety_snapshots`). The boat as it is today says nothing
 * about the day; this does. Codes and dates verbatim, worded by the page.
 */
export type IncidentBoatSafety = {
  boatName: string;
  /**
   * The departure no longer names the hull that was kept: the boat was swapped
   * or taken off after the count (dive-domain review D6). Said, never hidden.
   */
  boatChanged: boolean;
  /** The departure's own local day the notices were judged on. */
  judgedOn: string;
  capturedAt: string;
  papers: BoatPaperRecord;
  /**
   * The radio identity the emergency card printed (records review S1). Present only when the
   * snapshot kept a fact, so a log sealed
   * before it existed keeps its code; absent reads as not recorded.
   */
  radio?: BoatRadioRecord;
  notices: BoatSafetyNotice[];
  /**
   * The pre-departure checklist at the same instant as `notices` (issue
   * 2725), printed beside them and read from the taps as of the snapshot's
   * `capturedAt`. Present only when the input carries it, so a document
   * built without one keeps its code; absent reads as not kept.
   */
  checklist?: BoatChecklistAnswer;
};

export type IncidentTimelineEntry =
  | {
      kind: "diver" | "crew";
      occurredAt: string;
      checkpoint: string;
      subjectName: string;
      /** The stored event verbatim — `cleared` (a recorded correction) included. */
      action: "boarded" | "not_boarded" | "cleared";
      source: "live" | "offline";
      recordedByName: string;
      /**
       * What the crew observed about a person who was unaccounted for (ADR
       * 20260828-a-missing-diver-gets-a-sentence). After-dive checkpoints only,
       * so absent on most entries — and the reason this document can now say
       * "surfaced 200 m north, recovered by Reef Runner at 14:31" rather than
       * leaving an investigator an unexplained mark.
       */
      note?: string;
    }
  /**
   * One act on a buddy team (ADR 20260804-buddy-teams). Buddy was the only fact
   * on this document with no corresponding timeline entry: a pairing could be
   * rewritten or erased after an incident with no mark, and cancelling the
   * missing diver's booking removed the pairing pointing at them as a side
   * effect. These entries close that.
   *
   * `memberNames` is the membership **as it stood at that moment**, denormalised
   * when the act was recorded — the roster section prints who is on a team
   * *now*, and a dissolved team has no now. Consecutive entries for one team
   * diff to who joined or left.
   *
   * `teamNumber` is 0 for a team that no longer stands: the roster's numbering
   * runs over standing teams only, so a dissolved one has no number to print
   * and the page says so rather than inventing one.
   */
  | {
      kind: "buddy_team";
      occurredAt: string;
      /** Pairing is a decision about the departure, not about a checkpoint. */
      checkpoint: null;
      action: "formed" | "dissolved" | "member_added" | "member_removed";
      teamNumber: number;
      memberNames: string[];
      recordedByName: string;
      /**
       * The recorder said everyone on the team is 18 or over, where nothing on
       * file did. Present only when true, so a line without it
       * hashes as it did before the field existed.
       */
      adultsConfirmed?: true;
    }
  /**
   * A seat or crew place added, removed or moved **once the boat was due out**:
   * from the scheduled start, or from the
   * first departure roll-call mark if that came first (`rosterCutoff`). The
   * roster section prints who is on the boat now, and a seat taken off after
   * the boat left would otherwise vanish from the one document an
   * investigator compares the head count against. Before then, the roster is
   * still being made and is not this log's business. Names as the shop's
   * activity trail recorded them at the time.
   */
  | {
      kind: "roster_change";
      occurredAt: string;
      /** A roster change is about the departure, not about a checkpoint. */
      checkpoint: null;
      action: IncidentRosterChangeAction;
      /** Whose seat. */
      subjectName: string;
      /** Who made the change; the diver themselves for a self-cancel. */
      recordedByName: string;
      /** A `turned_away` line's category (H-20261015-who-may-turn-someone), never the evidence behind it. */
      reason?: TurnAwayReason;
    };

/** What happened to a seat, in the timeline's words (`roster_change`). */
export type IncidentRosterChangeAction =
  | "added"
  | "removed"
  | "moved_away"
  | "moved_here"
  /** Seen at the desk and turned away, the seat freed (H-20261015-who-may-turn-someone). */
  | "turned_away"
  | "crew_added"
  | "crew_removed"
  /**
   * A late line about a person since erased at their request: the trail kept
   * that something happened then, and nothing about whom. Its names are
   * empty.
   */
  | "erased";

/**
 * One incident report on the departure, as the log lists it: that it exists and where it stands,
 * **never what it
 * says**. What happened and who was hurt stay behind the report's own gate;
 * this list only stops a log being handed over that is silent about a report
 * the shop holds.
 */
export type IncidentLogReport = {
  /** Plumbing for the link; never printed and never hashed. */
  reportId: string;
  status: "draft" | "filed";
  /** Null on a draft that does not say yet. */
  kind: IncidentKind | null;
  severity: IncidentSeverity | null;
  filedAt: string | null;
  filedByName: string | null;
  addendaCount: number;
  createdAt: string;
  createdByName: string;
  /**
   * A draft deleted unfiled, and by whom (ADR 20261016-incident-drafts): still
   * listed, so a log never goes silent about a report somebody started.
   */
  deletedAt: string | null;
  deletedByName: string | null;
};

/**
 * Which recipe {@link incidentExportContentHash} follows. Version 1 is every
 * log printed before roster changes and incident reports joined the document;
 * version 2 hashes both, and the version itself. Version 3 seals boarding
 * certification evidence, while current cards are printed outside the seal.
 * Version 4 prints a seat governed by a retired refusal as the refusal, where
 * every earlier version printed `not_sent`.
 * A printout carries its version, so the previous recipes remain available.
 */
export const INCIDENT_EXPORT_HASH_VERSION = 4;
export type IncidentExportHashVersion = 1 | 2 | 3 | 4;

export type IncidentExportDocument = {
  meta: {
    shopName: string;
    shopSlug: string;
    timezone: string;
    depthUnit: DepthUnit;
    tripId: string;
    tripTitle: string;
    tripStartsAt: string;
    tripEndsAt: string;
    plannedDives: number;
    checkpoints: RollCallCheckpoint[];
    generatedAt: string;
    generatedByName: string;
  };
  /** Counts of records, not judgments: how many results of each kind stand at departure. */
  departureSummary: {
    /** Everyone on the manifest, divers or not (ADR 20261007-participant-types). */
    totalDivers: number;
    /** The same people by what they were doing aboard. */
    byType: ParticipantCounts;
    boarded: number;
    notBoarded: number;
    awaiting: number;
    crewAssigned: number;
  };
  roster: IncidentRosterEntry[];
  /**
   * **Seats the desk turned away, off the boat**: a seat turned
   * away that nobody at the boat recorded a result for at any checkpoint. It
   * is not in `roster` or in any `departureSummary` count, and the page
   * states it on a line of its own, so a turn-away before the first dock
   * count still leaves a sentence in the record. The reason is the category
   * only (H-20261015-who-may-turn-someone), never the answers behind it; null after erasure.
   *
   * Empty on a departure with none, and then outside the hash, so every log
   * printed without one keeps its code.
   */
  turnedAway: IncidentTurnedAwayEntry[];
  crew: IncidentCrewEntry[];
  /** Post-dive execution evidence, including fields staff explicitly left unknown. */
  executedDives: IncidentExecutedDive[];
  /**
   * The shop's own pre-departure line, in the shop's reading order, each with
   * its answer at generation time (ADR 20260824-pre-departure-safety-check).
   * `checked` is explicit rather than inferred from `occurredAt` being
   * non-null — the same "absence is stated, never blank" rule every other
   * field on this document follows. An empty array means the shop has
   * defined no checklist, which the UI states plainly rather than omitting
   * the section outright — the two read differently to an investigator.
   */
  preDepartureCheck: IncidentPreDepartureCheckEntry[];
  /**
   * The boat's snags open when it sailed, oldest first: the record says the crew left knowing them.
   * Empty for
   * a boat with none, and then outside the hash, so a log printed before the
   * field existed still matches a fresh export of the same records.
   */
  sailedWithSnags: IncidentSailedSnagEntry[];
  /**
   * The boat at the departure checkpoint, or null when no snapshot was
   * taken (no boat, or no departure roll call before it sailed): the page
   * states that absence rather than leaving the section out.
   */
  boatSafety: IncidentBoatSafety | null;
  /**
   * Why `boatSafety` is null, read off the departure as it stands: it names no
   * boat, or it does and nothing was kept (a log from before this record, a
   * count taken only after sailing, or a capture that failed). Worded without
   * claiming which, and left out of the content hash: it is today's reading of
   * the departure, not a fact of the day.
   */
  boatSafetyAbsence: "no_boat" | "not_kept" | null;
  /** Every stored roll-call event and crew count, oldest first. Empty is stated by the UI. */
  timeline: IncidentTimelineEntry[];
  /** The departure's incident reports, oldest first: a list, never their contents. */
  incidentReports: IncidentLogReport[];
  /** The recipe {@link contentHash} was made with, printed beside it. */
  hashVersion: IncidentExportHashVersion;
  /**
   * SHA-256 (hex) over the canonical JSON of the document's **printed facts**,
   * shown in the footer. Tamper-*evidence*, not a signature: re-generating the
   * export from unchanged records reproduces the same hash, so two copies of
   * this document can be checked against each other, and an edited printout no
   * longer matches a fresh export. It proves nothing about who generated it.
   *
   * Internal row ids (`tripId`, `shopSlug`, `bookingId`) are excluded — they
   * are plumbing the page never prints, and they change when a shop's data is
   * exported and re-imported even though the facts a verifier compares do not.
   * See {@link incidentExportContentHash}.
   */
  contentHash: string;
};
