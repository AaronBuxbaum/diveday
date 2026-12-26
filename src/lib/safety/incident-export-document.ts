import type { BuddyTeamEventAction } from "@/db/schema";
import type { RollCallCheckpoint, RollCallLabel } from "@/lib/boarding/manifests";
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import type { ParticipantCounts } from "@/lib/bookings/participant-types";
import type { CardKind } from "@/lib/certifications/card-kinds";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { type RecordWaiverStanding, waiverStanding } from "@/lib/waivers/waiver-records-standing";
import type {
  BoatChecklistAnswer,
  BoatPaperRecord,
  BoatRadioRecord,
  BoatSafetyNotice,
} from "./boat-safety";
import type { IncidentKind, IncidentSeverity } from "./incident-reports";

export type IncidentCertificationEvidence = {
  kind: CardKind;
  /** Agency code (`certification_agency` enum) — the UI maps it to a word. */
  agency: string;
  /** Ladder level code for `kind: "level"`, null otherwise. */
  level: string | null;
  /** Specialty code for `kind: "specialty"`, null otherwise. */
  specialty: string | null;
  /** The card number as the shop holds it; null on a self-declared card, never a diver-typed claim in evidence's place. */
  identifier: string | null;
  /** Stored card status verbatim (`pending` | `verified`) — never upgraded. */
  status: string;
  /** When staff last reviewed/confirmed the card, if they have. */
  reviewedAt: string | null;
  /** The staffer who made that review, null for older or imported evidence. */
  reviewedByName: string | null;
  /** Imported and never sighted here (ADR 20260724-import-verified-cards); must render distinctly. */
  imported: boolean;
  /**
   * The diver said so on a public form; nobody checked (ADR 20260820-attested-at-booking-verified-at-boarding).
   * The weakest thing here and must read so; true only while still unsighted.
   */
  selfDeclared: boolean;
};

/** Waiver codes this sealed document prints, frozen for the content hash; one {@link waiverStanding} via {@link INCIDENT_WAIVER_CODES}. */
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
   * The governing record after sign-once (`effectiveWaiverForBooking`), so it never contradicts the boarding
   * gate. Superseded or absent reads `not_sent`; a retired refusal still governs and prints as the hold.
   */
  state: IncidentWaiverState;
  signedAt: string | null;
  templateTitle: string | null;
  templateVersion: number | null;
  /** How the signature was recorded, verbatim; imported acceptances render distinctly (ADR 20260724-import-waiver-acceptance). */
  signatureMethod: string | null;
  /** The attesting staff member, only on a paper attestation. */
  recordedByName: string | null;
  /** When and by whom a physician's clearance was recorded: stated as its own fact. Null if never held. */
  medicalClearedAt: string | null;
  medicalClearedByName: string | null;
  /** When and by whom a physician's "not cleared" was recorded; exclusive with `medicalClearedAt` by check constraint. */
  medicalClearanceDeclinedAt: string | null;
  medicalClearanceDeclinedByName: string | null;
  /** The day printed on the evaluation, for either answer. */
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
 * One diver's side of a recorded buddy pairing. `teamNumber` makes pairings readable across pages, and
 * is stable (`listTripBuddyTeams`: formation instant, member names, `pairId`) so the code reproduces.
 */
export type IncidentBuddyPairing = {
  /** 1-based, in pairing order — printed as "Team 03". */
  teamNumber: number;
  /** Everyone else on the team (ADR 20260804-buddy-teams); `isCrew` keeps "paired with a divemaster" distinct from unpaired. */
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
  /** A held seat: contact, cards and waiver are deliberately empty and the page says why. Absent otherwise. */
  identityWithheld?: true;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /**
   * The recorded buddy team (ADR 20260804-buddy-teams), with recorder and time.
   * Why: `docs/engineering/code-notes/lib-safety-incident-export.md`, "buddy".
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
  /** Governed by a superseded, uncleared referral; recipes 1–3 hash it as `not_sent`. Absent otherwise. */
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
   * Ratings held at export time beside the job (`standingRatingsBesideJob`); no role history is kept.
   * Outside the integrity code, so a later promotion never breaks an earlier printout's match.
   */
  currentRatings: string[];
  rollCall: IncidentRollCallResult[];
  /** The teams this crew member led, by number; empty is stated in words. */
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

/** A boat snag open when the departure sailed (`snagsOpenWhenSailed`). */
export type IncidentSailedSnagEntry = {
  itemLabel: string;
  note: string;
  notedByName: string;
  notedAt: string;
};

/** The boat's papers and notices at the departure checkpoint (`departure_boat_safety_snapshots`), verbatim. */
export type IncidentBoatSafety = {
  boatName: string;
  /** The departure no longer names the kept hull; said, never hidden. */
  boatChanged: boolean;
  /** The departure's own local day the notices were judged on. */
  judgedOn: string;
  capturedAt: string;
  papers: BoatPaperRecord;
  /** The radio identity the emergency card printed; absent on older logs, which keep their code. */
  radio?: BoatRadioRecord;
  notices: BoatSafetyNotice[];
  /** The pre-departure checklist as of the snapshot; absent reads as not kept, keeping older codes. */
  checklist?: BoatChecklistAnswer;
};

export type IncidentTimelineEntry =
  | {
      kind: "diver" | "crew";
      occurredAt: string;
      checkpoint: RollCallCheckpoint;
      subjectName: string;
      /** The stored event verbatim — `cleared` (a recorded correction) included. */
      action: RollCallEventStatus;
      source: "live" | "offline";
      recordedByName: string;
      /** What the crew observed about an unaccounted-for person (ADR 20260828-a-missing-diver-gets-a-sentence); after-dive only. */
      note?: string;
    }
  /**
   * One act on a buddy team (ADR 20260804-buddy-teams), so a pairing cannot be rewritten after an incident
   * unmarked. `memberNames` is the membership at that moment; `teamNumber` 0 means the team no longer stands.
   */
  | {
      kind: "buddy_team";
      occurredAt: string;
      /** Pairing is a decision about the departure, not about a checkpoint. */
      checkpoint: null;
      action: BuddyTeamEventAction;
      teamNumber: number;
      memberNames: string[];
      recordedByName: string;
      /** The recorder said everyone is 18 or over where nothing on file did; present only when true. */
      adultsConfirmed?: true;
    }
  /**
   * A seat or crew place changed once the boat was due out (`rosterCutoff`), so a seat removed after
   * departure never vanishes from the head-count comparison. Names as recorded then.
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
  /** A late line about a person since erased: something happened, nothing about whom. */
  | "erased";

/** One incident report on the departure: that it exists and its state, never what it says. */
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
  /** A draft deleted unfiled, and by whom (ADR 20261016-incident-drafts); still listed. */
  deletedAt: string | null;
  deletedByName: string | null;
};

/**
 * The {@link incidentExportContentHash} recipe: v2 adds roster changes and reports, v3 seals boarding
 * cert evidence, v4 prints a retired refusal as the refusal. Older recipes stay available.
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
   * Seats the desk turned away with no boat result: on a line of their own, category only
   * (H-20261015-who-may-turn-someone), null after erasure. Empty is outside the hash.
   */
  turnedAway: IncidentTurnedAwayEntry[];
  crew: IncidentCrewEntry[];
  /** Post-dive execution evidence, including fields staff explicitly left unknown. */
  executedDives: IncidentExecutedDive[];
  /**
   * The shop's pre-departure checklist with answers (ADR 20260824-pre-departure-safety-check); `checked` is
   * explicit, and empty means no checklist defined, which the page states.
   */
  preDepartureCheck: IncidentPreDepartureCheckEntry[];
  /** Snags open when it sailed, oldest first; empty is outside the hash. */
  sailedWithSnags: IncidentSailedSnagEntry[];
  /** The boat at the departure checkpoint, or null with the absence stated. */
  boatSafety: IncidentBoatSafety | null;
  /** Why `boatSafety` is null, read today; worded without claiming which and outside the hash. */
  boatSafetyAbsence: "no_boat" | "not_kept" | null;
  /** Every stored roll-call event and crew count, oldest first. Empty is stated by the UI. */
  timeline: IncidentTimelineEntry[];
  /** The departure's incident reports, oldest first: a list, never their contents. */
  incidentReports: IncidentLogReport[];
  /** The recipe {@link contentHash} was made with, printed beside it. */
  hashVersion: IncidentExportHashVersion;
  /**
   * SHA-256 over the canonical JSON of the printed facts: tamper-evidence, not a signature. Internal ids
   * are excluded since they change on re-import. See {@link incidentExportContentHash}.
   */
  contentHash: string;
};

export const NOT_SENT_WAIVER: IncidentWaiverStatus = {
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
