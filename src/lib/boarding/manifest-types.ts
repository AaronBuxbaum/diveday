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
   * **What this person is doing on the boat** — diver, snorkeler or rider
   * (ADR 20261007-participant-types).
   *
   * Display only, and **never a filter**: every row on this list is a body the
   * crew counts at every checkpoint, whatever its type. A rider who stays
   * aboard is still somebody to account for before the lines come off, and a
   * snorkeler in the water is a person in the water — a head count that quietly
   * dropped either would be the one failure this list exists to prevent.
   */
  participantType: ParticipantType;
  /**
   * What the seat was sold as. Read with `participantType` by `leftDiving`
   * (src/lib/bookings/participant-types.ts): a seat sold to dive that is snorkeling or
   * riding now carries a warning-toned "booked as diver" on the rail.
   */
  bookedAs: ParticipantType;
  email: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /**
   * **The diver wrote a medical alert for the crew** on their standing
   * release (glossary *Medical alert for the crew*): the fact,
   * never the text, which only the owner, a manager and this departure's
   * crew read, one tap at a time (`showMedicalAlertAction`). False on a held
   * seat. Informs and never gates: no count, readiness or roll-call rule
   * reads it. Optional: absent on a manifest built by hand reads as none.
   */
  medicalAlert?: boolean;
  readiness?: ReadinessResult;
  /**
   * The name a held seat was booked under before it was matched to this
   * diver (H-20260724-one-person-per-email), so its `identity_unconfirmed` line can name both people
   * (`identityReasonText`) rather than say "might be someone else" with
   * nothing to compare. Absent on a seat that was never held.
   */
  identityClaim?: {
    bookedAs: string | null;
    /**
     * The emergency contact the desk recorded for the person on this held seat
     * (`bookings.held_emergency_contact_*`), which
     * `withholdHeldSeatParticulars` shows in place of the matched record's.
     * Null when none was recorded; absent on a manifest built by hand.
     */
    heldEmergencyContact?: { name: string; phone: string } | null;
  };
  /**
   * Set only by `withholdHeldSeatParticulars` (`src/lib/bookings/held-seat.ts`): this
   * row is a held seat and the matched person's particulars were cleared, so a
   * surface says they wait for confirmation instead of "Not on file".
   */
  identityWithheld?: boolean;
  /**
   * Set only by `withholdHeldSeatParticulars`, beside `identityWithheld`: the
   * contact the desk recorded for the person on this held seat.
   * Its own field, never `emergencyContact*`, which a withheld row leaves
   * empty, so no surface can show the matched record's next of kin as the
   * seat's (dive-domain review H7, security review Y3).
   */
  heldEmergencyContact?: { name: string; phone: string } | null;
  /**
   * Set beside `identityWithheld`: withholding dropped at least one blocker
   * measured against the matched person, so the crew line says other holds may
   * still apply. Deliberately a boolean with no category: which hold it was
   * (a medical one, say) is a fact about the matched person.
   */
  moreHoldsBehindConfirmation?: boolean;
  /** Rental kit line, including whether a fit was ever recorded at all. */
  rentalFit: RentalFitLine;
  /**
   * The diver *asked* for enriched air and holds a verified card. It is not a
   * record of what is in a cylinder: DiveDay logs no gas analysis, so the crew
   * still analyzes and signs for the actual mix before anyone breathes it.
   */
  nitroxRequested: boolean;
  /**
   * Whole years on the trip date, and whether that makes them a minor (H-20260730-minimum-age-gate-data).
   * Both null/false when the shop holds no date of birth — the captain reading
   * the boarding list sees nothing rather than an "unknown age" on most of the
   * boat. Not a gate: nothing here blocks boarding, it is a fact the crew is
   * entitled to know before the lines come off.
   */
  age?: number | null;
  /** Null on a held seat (`identityWithheld`): unknown, which is not "an adult". */
  minor?: boolean | null;
  /** The diver has a birthday today or within the callout window (H-20260730-minimum-age-gate-data). */
  birthday?: BirthdayCallout | null;
  /**
   * The word under this diver's name: "First dive with us", or "Back after" a long
   * gap. Null unless the diver themselves
   * said the crew may know, and null again an hour after the boat is home.
   *
   * Not a badge and not part of the one-capsule chain — it renders as muted
   * text under the name, so a diver with a birthday shows the birthday capsule
   * *and* this. Deliberately absent from the offline snapshot: a saved copy
   * cannot re-derive an expiry, and a stale welcome cue is worse than none.
   */
  welcomeCue?: WelcomeCue | null;
  /**
   * Whether the trip's deepest site goes past this diver's ceiling (H-20260724-certification-levels-agency-rules).
   * Carried here and not only on the roster because the plan for dive two is
   * made on the boat during the surface interval, from this list — which is
   * exactly when a depth advisory is actionable. Findings at strictness zero
   * (`src/lib/boarding/findings.ts`): never a gate.
   */
  advisories?: readonly BookingAdvisory[];
  /**
   * When and how the diver's medical currency was last established, for spotting
   * a statement going stale. Null unless the governing waiver is a clean
   * completion — digital (questionnaire), a staff-attested paper review, or a
   * contact-imported acceptance DiveDay never itself reviewed (`source:
   * "imported"`, ADR 20260724-import-waiver-acceptance — crew-facing surfaces
   * must render this distinctly from a real review, never folded into the same
   * label). Not carried into the offline snapshot (dock roll call doesn't need
   * it).
   */
  medicalWaiver?: MedicalWaiverMark | null;
  /**
   * A rider boarding, riding only, on a release a referral or a physician's
   * "no" holds (H-20261009-rider-snorkeler-medical, `riderMedicalHold`): never a blocker, always a warning
   * at the rail. A person fact, so a held seat drops it with the medical mark.
   */
  riderMedicalHold?: RiderMedicalHold | null;
  /**
   * A staffer cleared this seat's training mark in a way that relaxed a
   * boarding block — its course forms still owed, or a mark that
   * no longer held — and the crew sees who decided. Never a blocker.
   */
  trainingMarkCleared?: TrainingMarkCleared | null;
  /**
   * A training mark that stands on this seat: the course the
   * dive counts toward, and whether an instructor is on this departure's crew
   * as the manifest is read — a warning when not, never a blocker. Null on an
   * unmarked seat and on a mark that no longer stands (`training_mark_invalid`
   * says that).
   */
  trainingDive?: {
    courseTitle: string;
    instructorAboard: boolean;
    overRatio?: boolean;
    siteAttributionUnknown?: boolean;
    intro?: boolean;
  } | null;
  /**
   * Lodging / hotel location stated by diver on /ready (marker only, not a checkpoint).
   */
  hotelPickupLocation?: string | null;
  /** Staff-set pickup time for this booking (e.g. "07:15"). */
  pickupTime?: string | null;
  /**
   * The lunch note on this booking: a meal
   * preference for the galley, from the diver's Day-of form or the desk. Not
   * an allergy record (dive-domain review B1), and it gates nothing.
   */
  dietaryNote?: string | null;
  /**
   * When the diver said they were running late, already through
   * `runningLateShown`, so it is null on a seat that has arrived or been
   * released. Display only: `runningLateOnManifest` (src/lib/boarding/running-late.ts)
   * decides the row's line, and nothing in this file reads it.
   */
  runningLateAt?: Date | null;
  rollCall?: RollCallRecord;
  /** A prior offline presence needs a fresh count for this meeting. */
  recountRequired?: boolean;
  historicalReviewRequired?: boolean;
  rollCallContext?: RollCallCausalContext;
  /**
   * The buddy team staff put this diver on, when they did
   * (ADR 20260804-buddy-teams). Teammates are only ever people who are
   * actually aboard — the db assembly drops a member whose seat was since
   * cancelled, so a cancelled teammate can never raise an alert about someone
   * who is not on the boat. Display and alert input only; never a gate.
   */
  buddyTeam?: ManifestBuddyTeam | null;
  /**
   * The diver came through the counter: the seat is held and the arrival
   * trail has them seen (`seatCheckedIn`). Counter check-in and
   * boat roll call are two different questions — arrived vs. aboard — and
   * arrival used to have exactly one reader in the app
   * (the check-in page itself). Carrying it onto the manifest lets crew see
   * who already showed up even before boarding them.
   */
  checkedIn: boolean;
  /**
   * **The desk wrote this diver off and the seat went back on sale**
   * (`bookings.status === "no_show"`).
   *
   * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "notHere".
   */
  notHere?: boolean;
  /**
   * The desk saw this diver and turned them away (H-20261015-who-may-turn-someone): a released seat like
   * `notHere`, worded apart from it on the row. Never a gate; absent reads as
   * false. With no roll-call result it takes the seat out of every head count
   * ({@link isTurnedAwayOffBoat}).
   */
  turnedAway?: boolean;
  /**
   * Why the desk turned them away: the category only, never the evidence
   * behind it (H-20261015-who-may-turn-someone). Null after erasure or when unknown. The departure log
   * prints it on the seat's "turned away" line.
   */
  turnedAwayReason?: TurnAwayReason | null;
  /**
   * Whether a standing `boarded` result sits at a checkpoint **before** this
   * one. False at an after-dive checkpoint means a
   * `boarded` here would be this diver's first — they joined at the second
   * site — so the roll call shows their readiness the way the dock does.
   * Absent reads as true: a manifest assembled by hand, or an older snapshot,
   * says nothing it cannot back.
   */
  boardedEarlier?: boolean;
};

export type ManifestCrewMember = {
  recountRequired?: boolean;
  historicalReviewRequired?: boolean;
  /**
   * The crew member's `people.id` — the **subject** of their roll-call result
   * (ADR 20260803-per-person-crew-roll-call). Carrying it is what made a
   * per-person crew roll call reachable at all; dropping it is what foreclosed
   * one, since no id ever reached a surface that could name a crew member (ADR
   * 20260802). It is also the stable list key — two crew can share a full name.
   */
  id: string;
  fullName: string;
  photoPath?: string | null;
  /**
   * What this person is doing on **this** trip when the roster says so
   * (`effectiveCrewRoles`, src/lib/crew-and-boats/crew-roles.ts), otherwise their standing
   * shop-wide roles. Display only — the supervision ratio reads the per-trip
   * role and the shop-wide roles together, never this list.
   */
  roles: string[];
  /**
   * The standing professional ratings the job in `roles` does not already say
   * (`standingRatingsBesideJob`, src/lib/crew-and-boats/crew-roles.ts): an
   * Assistant Instructor rostered as the day's divemaster carries
   * `["assistant_instructor"]` here. Empty is the ordinary state. Read by the
   * departure log and the incident export, which are asked what rating each
   * professional held; never by the supervision ratio.
   */
  standingRatings: string[];
  /**
   * Who to call for **this crew member**, carried for exactly the reason a
   * diver's is: the glossary defines a manifest as every person on the boat
   * with their emergency contacts, and the printed sheet is what a coastguard
   * reads. Before these two fields the paper answered "who do we call?" for
   * nine paying divers and for neither of the two staff most reliably in the
   * water.
   *
   * Null is the ordinary state, not an error: nobody is asked for these at
   * hire. The row says so in words on paper rather than leaving a blank, so a
   * gap reads as a gap at the dock instead of at the hospital.
   */
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  /**
   * Their result at this checkpoint, read through the same predicates a diver's
   * is (`isNotBackAboard`, `carryForwardNotBoarded`). Absent means
   * nobody has said, which keeps the checkpoint open.
   */
  rollCall?: RollCallRecord;
  rollCallContext?: RollCallCausalContext;
  /**
   * The buddy teams this crew member leads or dives on
   * (ADR 20260804-buddy-teams). Crew hold no booking, so before that model a
   * divemaster leading a group was unrecordable and a diver placed with one
   * printed identically to a diver nobody paired. Carried here for the same
   * reason a diver's team is: a crew member who is back while a group they lead
   * is not is exactly the split the deck watches for.
   *
   * **Plural, unlike a diver's.** One divemaster commonly leads several groups
   * on one boat, which is how guided diving runs, so crew carry no "at most one
   * team" constraint — that rule is a statement about divers only, and it is
   * what keeps a diver's row unambiguous.
   */
  buddyTeams?: ManifestBuddyTeam[];
  /**
   * Other departures this person is also rostered on whose hours overlap this
   * one — they are printed aboard two hulls (`crewClashes`).
   *
   * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "clashes".
   */
  clashes?: { tripId: string; title: string }[];
};

/** One teammate, as the manifest carries them — a seated diver, or crew. */
export type BuddyTeammate =
  | { kind: "diver"; bookingId: string; fullName: string }
  | { kind: "crew"; personId: string; fullName: string };

/**
 * The buddy team one roster entry belongs to, from that entry's own point of
 * view (ADR 20260804-buddy-teams).
 *
 * `others` is everyone on the team **except** this person, which is what both
 * the chip and the alert read: a team is a fact about a group, but a row on the
 * manifest is a fact about one body, and the question that row answers is "who
 * am I supposed to be with?".
 *
 * Only members who are actually aboard appear. The db assembly drops a diver
 * whose seat was since cancelled, so an alert can never accuse someone who is
 * not on the boat; the teams panel keeps showing them so the team stays
 * dissolvable.
 */
export type ManifestBuddyTeam = {
  teamId: string;
  others: BuddyTeammate[];
};

/**
 * Buddy teams on the roll call (ADR 20260804-buddy-teams). The state a real
 * deck watches for is **at least one member back aboard while at least one is
 * not**. This predicate turns that watch into a first-class, derived attention
 * state on the manifest — quiet when a team's statuses agree, loud when they
 * split.
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "BuddyAlert".
 */
export type BuddyAlert = "separated_dock" | "separated_after_dive" | "teammate_ashore";

export type CrewRollCallCounts = {
  /** How many crew the trip names at all. Zero is its own open state. */
  crewAssigned: number;
  /** Assigned crew with no result of their own at this checkpoint. */
  crewAwaiting: number;
  /** Assigned crew a human recorded as not back aboard *after a dive*. */
  crewNotBackAboard: number;
  /** Assigned crew the per-person half already accounts for as ashore. */
  crewAshore: number;
};

/**
 * Why a checkpoint is not closed yet. Codes, not sentences — the UI picks the
 * words from each locale's staff bundle.
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-manifests.md`, "CrewIncompleteReason".
 */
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
  /** The single top reason this checkpoint is open — divers outrank crew. */
  reason: RollCallIncompleteReason | null;
  /**
   * The **crew half's own** reason, independent of the divers'. A surface that
   * renders a crew panel has to read this rather than `reason`: with a diver
   * still awaiting, `reason` is `divers_awaiting` and a crew panel keyed off it
   * would quietly show "nobody has attested" on a boat where a named crew
   * member has been recorded as not back aboard.
   */
  crewReason: CrewIncompleteReason | null;
  /** The crew counts this verdict was reached with, so no caller recomputes them. */
  crewCounts: CrewRollCallCounts;
};

export type TripManifest = {
  trip: {
    id: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    plannedDives: number;
    /**
     * The passenger capacity stored on this departure. `summary.overCapacity`
     * compares it with the people the crew has counted aboard, independently
     * of the boat certificate.
     */
    capacity: number;
    /** The assigned boat's total-occupant capacity, independent of certificates. */
    boatCapacity: number | null;
    /**
     * The boat's certificate passenger limit (`boats.certified_passengers`),
     * null for no boat or none recorded. The head count turns danger past it
     * (`passengersAboveCertificateAboard`).
     */
    certifiedPassengers: number | null;
    /**
     * The certificate's total persons, crew included
     * (`boats.certified_total_persons`); null for no boat or none
     * recorded. The head count turns danger past it.
     */
    certifiedTotalPersons: number | null;
    /**
     * A rehearsal (ADR 20261012-rehearsal-departures): the paper manifest says
     * so beside souls on board.
     */
    isRehearsal: boolean;
    /** Past no-decompression limits: the roll call reminds crew to check technical cards. */
    exceedsNoDecoLimits?: boolean;
    /** A cancelled departure: the dock takes no rider. */
    cancelled: boolean;
  };
  checkpoint: RollCallCheckpoint;
  crew: (ManifestCrewMember & {
    /**
     * This crew member is back and at least one teammate is not — the same
     * derivation a diver's row carries, on the same terms (ADR
     * 20260804-buddy-teams).
     */
    buddyAlert: BuddyAlert | null;
    /**
     * Who raises it: the teammates' full names, empty without an alert.
     * Absent on a hand-built row, which reads as the generic words.
     */
    buddyMissing?: string[];
  })[];
  /**
   * Whether this checkpoint is closed — divers *and* crew. Derived here so the
   * live page and the offline copy cannot drift apart; the offline view
   * recomputes it with `rollCallCompleteness` because its `awaiting` count comes
   * from events on the device, not from this snapshot.
   */
  completeness: RollCallCompleteness;
  divers: (ManifestDiverInput & {
    readiness: ReadinessResult;
    rollCall: ManifestDiverInput["rollCall"];
    /**
     * This diver is back and at least one teammate is not (`buddyAlertFor`).
     * Derived here — the one derivation both the screen and the tests read —
     * and deliberately absent from the offline snapshot: a saved copy cannot
     * know who came back, so it displays teams and computes nothing.
     */
    buddyAlert: BuddyAlert | null;
    /**
     * Who raises it: the teammates' full names, empty without an alert.
     * Absent on a hand-built row, which reads as the generic words.
     */
    buddyMissing?: string[];
  })[];
  summary: {
    /**
     * **Every person the boat counts** — divers, snorkelers and riders alike.
     * The name predates the other two types. It is every row on this list but
     * a seat the desk turned away that nobody at the boat has answered for
     * (`isTurnedAwayOffBoat`): that row stays on the list and out
     * of every count below, so the count row still sums to this number.
     */
    totalDivers: number;
    /**
     * The same people split by what they are doing aboard. Informs the words
     * on screen ("12 aboard: 9 diving, 2 snorkeling, 1 riding") and never the
     * count that closes a checkpoint, which is {@link totalDivers}.
     */
    byType?: ParticipantCounts;
    ready: number;
    blocked: number;
    boarded: number;
    /** Divers deliberately left ashore, including carried-forward defaults. */
    notBoarded: number;
    /**
     * Divers a human recorded as **not back aboard** after a dive — the
     * missing-diver count. Always 0 at `departure`, where `not_boarded` means
     * "never left the dock" instead (`isNotBackAboard`).
     */
    notBackAboard: number;
    awaiting: number;
    /** A subset of awaiting whose earlier offline observation needs a fresh count. */
    recountRequired?: number;
    historicalReviewRequired?: number;
    /**
     * `awaiting + notBackAboard`. The number that decides whether this
     * checkpoint's diver half is closed — never `awaiting` on its own.
     */
    unaccountedFor: number;
    /**
     * **How many passengers are aboard beyond this trip's configured
     * capacity**, 0 when within it.
     *
     * `boarded`, not the roster: a manifest lists every non-cancelled booking,
     * including a seat the counter released as a no-show, so counting rows
     * would raise an alarm about paper. Counting bodies the crew have recorded
     * aboard raises it about the departure.
     *
     * It exists because nothing on the boarding path refuses: a diver marked
     * not here has a released seat a walk-in can buy, and boarding them at the
     * rail takes it back (`reclaimReleasedSeat`, src/db/boarding/manifests/) rather
     * than refusing a body the crew is looking at. Over-capacity is the
     * consequence that must then be *said*, since it is no longer prevented.
     * Attention state only — it gates nothing, here or anywhere.
     */
    overCapacity: number;
    /** Passengers and crew counted aboard beyond the assigned boat's capacity. */
    overBoatCapacity: number;
    /**
     * **Divers the desk wrote off and nobody at the boat has spoken for** —
     * `notHere` rows with no roll-call result of any kind.
     *
     * A subset of {@link awaiting}, deliberately, rather than a bucket beside
     * it. Two things fall out of that. The count row's entries stay mutually
     * exclusive and still sum to `totalDivers`, so nothing double-counts a
     * diver the desk released *and* the crew then marked not boarded. And the
     * rule that closes a checkpoint stays the crew's: a statement made at a
     * desk does not account for a body at the rail, which is the same
     * precedence `noShowGate`'s `already_boarded` refusal sets in the other
     * direction (src/lib/boarding/no-show.ts).
     *
     * What it does change is who the crew are *expecting*. The head count's
     * denominator drops a released seat, so the figure is a fraction of the
     * people who could actually walk up the gangway rather than of the paper.
     */
    notHere: number;
  };
};

/** Who cleared a seat's training mark over a boarding block, and which one. */
export type TrainingMarkCleared = {
  byName: string | null;
  reason: "forms_owed" | "mark_invalid";
};
