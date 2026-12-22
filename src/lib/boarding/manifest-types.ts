import type { BookingAdvisory } from "@/lib/boarding/findings";
import type { ParticipantCounts, ParticipantType } from "@/lib/bookings/participant-types";
import type { WelcomeCue } from "@/lib/day/welcome-cue";
import type { BirthdayCallout } from "@/lib/people/age";
import type { RentalFitLine } from "@/lib/trips/dive-prep";
import type { MedicalWaiverMark, RiderMedicalHold } from "@/lib/waivers/waivers";
import type { ReadinessResult } from "./readiness";
import type { RollCallCheckpoint, RollCallRecord } from "./roll-call";
import type { RollCallCausalContext } from "./roll-call-causality";
import type { TurnAwayReason } from "./turn-away";

export type ManifestDiverInput = {
  bookingId: string;
  /** Confirmed identity for physical totals only; absent on older saved copies. */
  personId?: string;
  fullName: string;
  /** Their picture, withheld on a held seat whose matched record is not confirmed. */
  photoPath?: string | null;
  /**
   * Diver, snorkeler or rider (ADR 20261007-participant-types). Display only, never a filter: every
   * row is a body the crew counts at every checkpoint.
   */
  participantType: ParticipantType;
  /** What the seat was sold as; with `participantType`, `leftDiving` warns "booked as diver". */
  bookedAs: ParticipantType;
  email: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /**
   * The diver wrote a medical alert for the crew: the fact, never the text (`showMedicalAlertAction`).
   * False on a held seat; informs and never gates.
   */
  medicalAlert?: boolean;
  medicalAlertRelease?: string;
  readiness?: ReadinessResult;
  /** The name a held seat was booked under (H-20260724-one-person-per-email), so its line names both people. */
  identityClaim?: {
    bookedAs: string | null;
    /** The desk's recorded contact for the person on this held seat; null when none. */
    heldEmergencyContact?: { name: string; phone: string } | null;
  };
  /** Set only by `withholdHeldSeatParticulars`: the matched person's particulars were cleared. */
  identityWithheld?: boolean;
  /** The desk's contact for the held seat, never `emergencyContact*`, so no matched record's next of kin shows. */
  heldEmergencyContact?: { name: string; phone: string } | null;
  /** Withholding dropped a blocker measured against the matched person: a boolean, since the category is theirs. */
  moreHoldsBehindConfirmation?: boolean;
  rentalFit: RentalFitLine;
  /** The diver asked for nitrox and holds a verified card; not a gas analysis, which the crew still does. */
  nitroxRequested: boolean;
  /** Whole years on the trip date (H-20260730-minimum-age-gate-data); null with no date of birth. Not a gate. */
  age?: number | null;
  /** Null on a held seat (`identityWithheld`): unknown, which is not "an adult". */
  minor?: boolean | null;
  /** H-20260730-minimum-age-gate-data. */
  birthday?: BirthdayCallout | null;
  /**
   * "First dive with us" or "Back after" a gap, only with the diver's consent, for an hour past
   * return. Not in the offline snapshot: a saved copy cannot re-derive the expiry.
   */
  welcomeCue?: WelcomeCue | null;
  /**
   * Depth advisories (H-20260724-certification-levels-agency-rules), carried for the surface interval's
   * dive-two plan; findings at strictness zero, never a gate.
   */
  advisories?: readonly BookingAdvisory[];
  /**
   * When medical currency was last established, on a clean completion only. An `"imported"` source
   * (ADR 20260724-import-waiver-acceptance) must render distinctly from a real review.
   */
  medicalWaiver?: MedicalWaiverMark | null;
  /** A rider under a referral or a "no" (H-20261009-rider-snorkeler-medical): a warning at the rail, never a blocker. */
  riderMedicalHold?: RiderMedicalHold | null;
  /** Who cleared a training mark over a boarding block; never a blocker. */
  trainingMarkCleared?: TrainingMarkCleared | null;
  /** A standing training mark and whether an instructor is on the crew: a warning, never a blocker. */
  trainingDive?: {
    courseTitle: string;
    instructorAboard: boolean;
    overRatio?: boolean;
    siteAttributionUnknown?: boolean;
    intro?: boolean;
  } | null;
  /** Stated by the diver on /ready; a marker, not a checkpoint. */
  hotelPickupLocation?: string | null;
  /** Staff-set, e.g. "07:15". */
  pickupTime?: string | null;
  /** A meal preference; not an allergy record, and it gates nothing. */
  dietaryNote?: string | null;
  /** Already through `runningLateShown`; display only (`runningLateOnManifest`). */
  runningLateAt?: Date | null;
  rollCall?: RollCallRecord;
  /** A prior offline presence needs a fresh count for this meeting. */
  recountRequired?: boolean;
  historicalReviewRequired?: boolean;
  rollCallContext?: RollCallCausalContext;
  /**
   * ADR 20260804-buddy-teams. Teammates are only people aboard, so a cancelled one never raises an
   * alert. Display and alert input only; never a gate.
   */
  buddyTeam?: ManifestBuddyTeam | null;
  /** Came through the counter (`seatCheckedIn`): arrived, which is not aboard. */
  checkedIn: boolean;
  /** The desk wrote this diver off (`docs/engineering/code-notes/lib-boarding-manifests.md`, "notHere"). */
  notHere?: boolean;
  /**
   * The desk turned them away (H-20261015-who-may-turn-someone). Never a gate; with no roll-call
   * result it leaves every head count ({@link isTurnedAwayOffBoat}).
   */
  turnedAway?: boolean;
  /** The category only, never the evidence; null after erasure. */
  turnedAwayReason?: TurnAwayReason | null;
  /**
   * Whether a standing `boarded` sits at an earlier checkpoint; false after a dive means they joined
   * at the second site. Absent reads as true.
   */
  boardedEarlier?: boolean;
};

export type ManifestCrewMember = {
  recountRequired?: boolean;
  historicalReviewRequired?: boolean;
  /** The subject of their roll-call result (ADR 20260803-per-person-crew-roll-call); also the list key. */
  id: string;
  fullName: string;
  photoPath?: string | null;
  /** This trip's roles when rostered, else standing ones. Display only; never the supervision ratio. */
  roles: string[];
  /** Standing ratings the job does not already say (`standingRatingsBesideJob`); never the supervision ratio. */
  standingRatings: string[];
  /**
   * Who to call for this crew member: a manifest is every person aboard with their contacts. Null
   * is ordinary, and the paper says so in words.
   */
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /** Read through the diver predicates; absent keeps the checkpoint open. */
  rollCall?: RollCallRecord;
  rollCallContext?: RollCallCausalContext;
  /**
   * The buddy teams this crew member leads or dives on (ADR 20260804-buddy-teams). Plural: one
   * divemaster leads several groups, so crew carry no one-team rule.
   */
  buddyTeams?: ManifestBuddyTeam[];
  /** Overlapping departures they are also rostered on (`docs/engineering/code-notes/lib-boarding-manifests.md`, "clashes"). */
  clashes?: { tripId: string; title: string }[];
};

export type BuddyTeammate =
  | { kind: "diver"; bookingId: string; fullName: string }
  | { kind: "crew"; personId: string; fullName: string };

/**
 * One roster entry's buddy team from its own view (ADR 20260804-buddy-teams): `others` is everyone
 * else. Only members aboard appear, so an alert never accuses someone not on the boat.
 */
export type ManifestBuddyTeam = {
  teamId: string;
  others: BuddyTeammate[];
};

/**
 * A team split: at least one member back aboard while one is not
 * (`docs/engineering/code-notes/lib-boarding-manifests.md`, "BuddyAlert").
 */
export type BuddyAlert = "separated_dock" | "separated_after_dive" | "teammate_ashore";

export type CrewRollCallCounts = {
  /** Zero is its own open state. */
  crewAssigned: number;
  crewAwaiting: number;
  /** Recorded not back aboard after a dive. */
  crewNotBackAboard: number;
  crewAshore: number;
};

/** Codes, not sentences (`docs/engineering/code-notes/lib-boarding-manifests.md`, "CrewIncompleteReason"). */
export type CrewIncompleteReason =
  | "crew_not_back_aboard"
  | "crew_none_assigned"
  | "crew_none_aboard"
  | "crew_awaiting";

export type RollCallIncompleteReason =
  | "no_divers"
  | "divers_not_back_aboard"
  | "divers_awaiting"
  | CrewIncompleteReason;

export type RollCallCompleteness = {
  complete: boolean;
  diversAccountedFor: boolean;
  crewAccountedFor: boolean;
  /** Divers outrank crew. */
  reason: RollCallIncompleteReason | null;
  /** The crew half's own reason: a crew panel keyed off `reason` would hide a crew member not back aboard. */
  crewReason: CrewIncompleteReason | null;
  crewCounts: CrewRollCallCounts;
};

export type TripManifest = {
  trip: {
    id: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    plannedDives: number;
    /** Compared with the people counted aboard (`summary.overCapacity`), independent of the certificate. */
    capacity: number;
    boatCapacity: number | null;
    /** `boats.certified_passengers`; the head count turns danger past it. */
    certifiedPassengers: number | null;
    /** `boats.certified_total_persons`, crew included; the head count turns danger past it. */
    certifiedTotalPersons: number | null;
    /** ADR 20261012-rehearsal-departures: the paper manifest says so. */
    isRehearsal: boolean;
    exceedsNoDecoLimits?: boolean;
    cancelled: boolean;
  };
  checkpoint: RollCallCheckpoint;
  crew: (ManifestCrewMember & {
    /** Back while a teammate is not, as a diver's row derives it (ADR 20260804-buddy-teams). */
    buddyAlert: BuddyAlert | null;
    /** The teammates' names; absent on a hand-built row. */
    buddyMissing?: string[];
  })[];
  /** Divers and crew, derived here so the live page and the offline copy cannot drift. */
  completeness: RollCallCompleteness;
  divers: (ManifestDiverInput & {
    readiness: ReadinessResult;
    rollCall: ManifestDiverInput["rollCall"];
    /** Back while a teammate is not (`buddyAlertFor`); absent offline, where nobody knows who came back. */
    buddyAlert: BuddyAlert | null;
    /** The teammates' names; absent on a hand-built row. */
    buddyMissing?: string[];
  })[];
  summary: {
    /**
     * Every person the boat counts, whatever their type, except a turned-away seat nobody at the boat
     * answered for (`isTurnedAwayOffBoat`); the count row still sums to it.
     */
    totalDivers: number;
    /** By type, for the words only; the checkpoint closes on {@link totalDivers}. */
    byType?: ParticipantCounts;
    ready: number;
    blocked: number;
    boarded: number;
    notBoarded: number;
    /** The missing-diver count; always 0 at `departure` (`isNotBackAboard`). */
    notBackAboard: number;
    awaiting: number;
    recountRequired?: number;
    historicalReviewRequired?: number;
    /** What closes the diver half: never `awaiting` alone. */
    unaccountedFor: number;
    /**
     * Passengers aboard beyond capacity: counted bodies, not rows. Nothing on the boarding path
     * refuses (`reclaimReleasedSeat`), so over-capacity must be said; it gates nothing.
     */
    overCapacity: number;
    overBoatCapacity: number;
    /**
     * Written-off rows nobody at the boat has spoken for: a subset of {@link awaiting}, so the count
     * row still sums and a desk statement never closes a checkpoint (see `noShowGate`).
     */
    notHere: number;
  };
};

export type TrainingMarkCleared = {
  byName: string | null;
  reason: "forms_owed" | "mark_invalid";
};
