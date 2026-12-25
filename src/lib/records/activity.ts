import type { BoardingObservationConflict } from "@/lib/boarding/boarding-observations";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import type { CardKind } from "@/lib/certifications/card-kinds";
import type { CatchUpKind } from "@/lib/day/catch-up";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import type { CourseAdmissionRefusal } from "@/lib/training/course-admission";

/**
 * What the shop's trail can say: a closed set of codes for `activity_events` rows and the names each
 * needs; words are picked at render (`src/i18n/activity-labels.ts`). A new sentence is a new code here
 * and a line in both bundles, never free text.
 */

/**
 * Values are names as recorded at the time, not ids, so erasure reaches in ({@link ACTIVITY_REDACTED}).
 * `ActivitySystemReason`: why the system, not a person, wrote a line (`activity_events.system_reason`);
 * only reasons with a writer are listed.
 */
const SYSTEM_REASONS = [
  "minimum_not_met",
  "shore_contact_stopped",
  "bookkeeper_stopped",
  "scheduled_backup",
] as const;
export type SystemReason = (typeof SYSTEM_REASONS)[number];

type ActivityParamShapes = {
  /** A diver arrived and a staffer recorded it. */
  counter_check_in: { diver: string };
  /** A staffer took an arrival back. */
  counter_check_in_undone: { diver: string };
  /** A staff-only note was written, on a seat or on a diver's record. */
  note_added: { actor: string; diver: string };
  /** That note was deleted. Soft, like every delete; the line stays. */
  note_deleted: { actor: string; diver: string };
  /** A deleted note was put back by its Undo, the same row. */
  note_restored: { actor: string; diver: string };
  /** A deleted card put back by its Undo, in its prior review state. */
  card_restored: { actor: string; diver: string; cardType: CardKind };
  /**
   * A staffer attested a held booking is the matched diver, on the roster (`confirmBookingIdentity`).
   * The tap hands over waiver, cards and prepaid dives, so the trail is what makes it safe.
   */
  identity_confirmed: { actor: string; diver: string };
  /** …or "not the same person": the seat became a new diver (`splitBookingIdentity`). */
  identity_split: { actor: string; diver: string };
  /** The same split, on the record the seat left; `diver` is that record's name. */
  identity_split_off: { actor: string; diver: string };
  /** …or "another diver on file": the seat moved and stays held (`repointHeldBooking`); `diver` is the booked-as name. */
  identity_repointed: { actor: string; diver: string };
  /** The same move, on the record the seat left; `diver` is that record's name. */
  identity_repointed_off: { actor: string; diver: string };
  /** The same move, on the record the seat now waits on; `diver` is that record's name. */
  identity_repointed_onto: { actor: string; diver: string };
  /** Two records merged (`mergeDiverRecords`), on the kept record: `diver` after, `merged` the other's name. */
  diver_merged: { actor: string; diver: string; merged: string };
  /** A merge set aside an imported release newer than an uncleared referral, so the hold still governs. */
  diver_merge_import_set_aside: { actor: string; diver: string; merged: string };
  /** A seat was taken off a departure. */
  booking_removed: { actor: string; diver: string };
  /** …and put back. */
  booking_restored: { actor: string; diver: string };
  /** A no-show mark, which is also the seat release: the trail is the only record of who released it. */
  booking_no_show: { actor: string; diver: string };
  /** …and took it back, which puts the diver back on the expected list. */
  booking_no_show_undone: { actor: string; diver: string };
  /**
   * …or tried to and could not: the seat was gone. `reason` is which limit refused (sold seat, ratio,
   * unstaffed session, card, age), since each asks for a different next act.
   */
  booking_no_show_undo_refused: {
    actor: string;
    diver: string;
    reason: "trip_full" | "divers_full" | CourseAdmissionRefusal | BoardingObservationConflict;
  };
  /** A dock sighting that could not take its seat back was set aside; the seat stays released. */
  boarding_observation_dismissed: { actor: string; diver: string };
  /** A seat's participant type changed (ADR 20261007-participant-types), which decides its gates. */
  participant_type_changed: {
    actor: string;
    diver: string;
    from: ParticipantType;
    type: ParticipantType;
    certCheck: "none" | "cleared" | "overridden";
    cleared: string;
    atSea: "yes" | "no";
  };
  /** A course form's medical mark went on (`marked` yes) or off; this line is the mark's whole history. */
  course_form_medical_changed: { actor: string; form: string; marked: "yes" | "no" };
  /** A seat marked a training dive for the diver's course, so it is asked the course's forms. */
  training_dive_marked: { actor: string; diver: string; course: string };
  /** …or cleared; `formsOwed` yes means clearing relaxed a boarding block. */
  training_dive_cleared: { actor: string; diver: string; course: string; formsOwed: "yes" | "no" };
  /** …or the crew boarded them anyway: the boat carried somebody the desk had written off. */
  booking_no_show_boarded: { actor: string; diver: string };
  /** …or the crew reported them not back aboard after a dive, which also takes the seat back. */
  booking_no_show_missing_after_dive: { actor: string; diver: string };
  /**
   * The desk turned away a diver readiness would not board (H-20261015-who-may-turn-someone); never
   * `booking_no_show`. `reason` is a blocker category, never the evidence.
   */
  booking_turned_away: { actor: string; diver: string; reason: TurnAwayReason };
  /** Somebody was put on the crew for a departure. */
  crew_assigned: { actor: string; crew: string };
  /** …or taken off it. */
  crew_removed: { actor: string; crew: string };
  /** The weather called the day off. */
  blowout_called: { actor: string };
  /** An incident report or addendum filed (ADR 20261012-incident-reports); the actor only. */
  incident_report_filed: { actor: string };
  incident_report_addendum_added: { actor: string };
  incident_draft_discarded: { actor: string };
  incident_legal_hold_set: { actor: string };
  incident_legal_hold_released: { actor: string };
  /** "Missing diver, alert owners now", and the diver found; the actor only. */
  missing_diver_alert_raised: { actor: string };
  missing_diver_found: { actor: string };
  /** A planned dive the crew recorded not made, and its undo. */
  dive_not_made: { actor: string; dive: string };
  dive_not_made_undone: { actor: string; dive: string };
  /** A staffer seated a diver. */
  seat_added: { actor: string; diver: string };
  /** …by a diver, for a friend, from their own trip link (the actor is the lead). */
  seat_added_from_trip_link: { actor: string; diver: string };
  /** A staffer emailed a diver an invitation to this departure (the counter's "another day"). */
  departure_offered: { actor: string; diver: string };
  /** …as an unrostered rider the crew added from the manifest. */
  rider_added_at_dock: { actor: string; diver: string };
  /** A seat moved to another departure (ADR 20261013-staff-move-a-seat); `turnedAway` yes keeps the strip quiet. */
  seat_moved_away: { actor: string; diver: string; turnedAway?: "yes" };
  /** …and the departure it moved to says where it came from. */
  seat_moved_here: { actor: string; diver: string };
  /** A staffer sent one note to everyone booked on the departure. */
  departure_note_sent: { actor: string };
  /** A diver asked for their booking link again. */
  booking_link_requested: { actor: string };
  /** A diver claimed the seat somebody else had booked for them. */
  seat_claimed: { actor: string };
  /** A diver gave up their own seat from their trip-prep link, with no card refund. */
  seat_self_cancelled: { actor: string };
  /** …and the shop's cancellation window refunded them by card. */
  seat_self_refunded: { actor: string };
  /** The same two acts on a held seat: the guessed match is not named as the canceller. */
  seat_holder_cancelled: { actor: string };
  seat_holder_refunded: { actor: string };
  /** A party lead's own cancel took an unclaimed seat they booked with it. */
  party_seat_self_cancelled: { actor: string; diver: string };
  /** …and the shop's cancellation window refunded that seat by card. */
  party_seat_self_refunded: { actor: string; diver: string };
  /** A staffer opened a diver's physician's evaluation. */
  medical_clearance_opened: { actor: string; diver: string };
  /** A staffer opened the signed doctor's form a diver sent from the doctor's page. */
  diver_medical_form_opened: { actor: string; diver: string; record?: string };
  /** A staffer accepted the form a diver sent as the physician's evaluation. */
  medical_diver_form_accepted: { actor: string; diver: string; record?: string };
  /** A staffer did not use the form a diver sent, and it was deleted. */
  medical_diver_form_not_used: { actor: string; diver: string; record?: string };
  /** A physician's answer recorded from a letter dated before the referral it answers; ids are the audit. */
  medical_answered_by_earlier_letter: {
    actor: string;
    diver: string;
    evaluated: string;
    referred: string;
    signed: string;
    referral: string;
    record: string;
    outcome: string;
  };
  /** The owner queued a connected ledger's earlier checkouts: provider, count, start day; no ids or diver. */
  integration_backfill_sent: { actor: string; provider: string; count: string; since: string };
  /** An owner or manager read a diver's full medical questionnaire. */
  medical_answers_read: { actor: string; diver: string };
  /** A scheduled backup carried divers' medical answers: one line per run, no actor (`scheduled_backup`). */
  scheduled_backup_medical_answers: { count: string; delivery: string };
  /** The first backup holding this diver's medical answers, said once on their trail. */
  scheduled_backup_holds_medical_answers: { diver: string };
  /** An owner or manager looked into a broken-seal release, with a note; the nightly check stops counting it. */
  waiver_seal_acknowledged: { actor: string; diver: string };
  /** A counter QR shown for a release: the code can sign as the diver. */
  waiver_counter_code_shown: { actor: string; diver: string };
  /** A guardian was confirmed at the counter before a minor's release code was shown. */
  waiver_counter_guardian_confirmed: { actor: string; diver: string };
  /** Copy link on a seatless release: the URL can sign as the diver for every seat. */
  waiver_link_copied: { actor: string; diver: string };
  /** Answers arrived through a door after the release was signed elsewhere and were not saved; the diver is the actor. */
  waiver_answers_after_signing: { actor: string; diver: string };
  /** A medical alert read for the crew; never written offline. */
  medical_alert_read: { actor: string; diver: string; departure?: string };
  /** An offline copy saved with medical alert words (H-20261023-medical-alert-for-the): one line per diver, server-written. */
  medical_alert_saved_offline: { actor: string; diver: string; departure?: string };
  /** A packet printed with medical alert words: one line per diver per print. */
  medical_alert_printed: { actor: string; diver: string; departure?: string };
  /** An emergency medical-alert read by someone the crew rule refuses; never de-duplicated. */
  medical_alert_emergency_read: { actor: string; diver: string; departure?: string };
  /** A stored birth date cleared by "They're 18 or older"; kept because a later date drops the answer columns. */
  date_of_birth_cleared_as_adult: { actor: string; diver: string };
  /** A staffer downloaded a diver's own record. */
  record_exported: { actor: string; diver: string };
  drysuit_experience_recorded: { actor: string; diver: string };
  drysuit_experience_cleared: { actor: string; diver: string };
  /** A staffer opened a seat's dispute sheet, which leaves the shop. */
  dispute_sheet_printed: { actor: string; diver: string };
  /** Running late recorded from the diver's message, so "said {time}" names who entered it. */
  running_late_from_message: { actor: string; diver: string };
  /**
   * Money a staffer decided about, so the log answers "who refunded this?". A staff order refund via
   * Stripe names no diver: the order is the object, where erasure scrubs the name.
   */
  order_refunded: { actor: string };
  purchase_recorded: { actor: string };
  local_order_opened: { actor: string };
  local_order_voided: { actor: string };
  course_followup_claimed: { actor: string };
  course_followup_released: { actor: string };
  /** An open invoice or bench ticket recorded paid at the counter; Stripe cannot un-pay it. One code per method. */
  order_paid_cash: { actor: string };
  order_paid_card_machine: { actor: string };
  /** Charged to a resort guest's room. */
  order_paid_room_charge: { actor: string };
  /** A held counter payment recorded nothing: the order was no longer open; the tapper's drawer is off. */
  counter_payment_not_recorded: { actor: string };
  /** The same, because the diver paid the invoice online inside the hold. */
  counter_payment_not_recorded_paid_online: { actor: string };
  /** Card money on an already-closed checkout, sent back from the Orders index. */
  paid_after_close_refunded: { actor: string };
  /** A removed seat's payment was refunded by card. */
  seat_refunded: { actor: string; diver: string };
  seat_payment_kept: { actor: string; diver: string };
  /** A seat was marked waived: a free place, the shop's call. */
  payment_waived: { actor: string; diver: string };
  /** A seat was marked refunded without moving money through DiveDay. */
  payment_marked_refunded: { actor: string; diver: string };
  /** A seat marked Paid on less than it owed; the rest written off. */
  payment_balance_written_off: { actor: string; diver: string };
  /** A seat took its share of one party payment; the amount is on the payment trail. */
  party_marked_paid: { actor: string; diver: string };
  /** A Stripe-dashboard refund on a party checkout matched to this seat. */
  dashboard_refund_matched: { actor: string; diver: string };
  payment_hold_handled: { actor: string; diver: string };
  /** Who changed the board: the schedule builder's four acts; a repeating departure is one line on its first instance. */
  departure_added: { actor: string };
  series_added: { actor: string };
  departure_moved: { actor: string };
  departure_boat_changed: {
    actor: string;
    fromBoat: string;
    toBoat: string;
    hasFromBoat: string;
    hasToBoat: string;
    snapshot: string;
  };
  departure_copied: { actor: string };
  departure_deleted: { actor: string };
  session_level_followed_course: { actor: string; from: string; to: string };
  /** An erasure renamed a departure; no longer written, kept so past lines read. */
  departure_retitled_by_erasure: { actor: string };
  /** The departure came off with the rest of its run, via the blow-out cascade. */
  series_cancelled: { actor: string };
  /** The system called the departure off: no actor, `reason` is the `system_reason` (`src/db/trips/trips-minimum.ts`). */
  departure_called_off_automatically: { reason: SystemReason };
  /** The shop answered, changed or removed a public review reply; names no reviewer. */
  review_replied: { actor: string };
  review_reply_edited: { actor: string };
  review_reply_deleted: { actor: string };
  /** Who set the shore contact's alert address (H-20261014-stale-roll-call-recipients); no address in the line. */
  shore_alert_contact_set: { actor: string };
  /** A boat's certificate limit or paper date changed: field (`BOAT_PAPER_FIELDS`) and both values. */
  boat_papers_changed: { actor: string; boat: string; field: string; from: string; to: string };
  shore_alert_contact_changed: { actor: string };
  shore_alert_contact_cleared: { actor: string };
  /** The shore contact stopped alerts by link: no actor, allowed by the table's check for this code only. */
  shore_alert_contact_stopped: Record<string, never>;
  /** Who set the bookkeeper's month-end address; no address in the line. */
  bookkeeper_email_set: { actor: string };
  bookkeeper_email_changed: { actor: string };
  bookkeeper_email_cleared: { actor: string };
  /** The same address re-saved by someone else, who now stands behind it; never silent. */
  bookkeeper_email_vouched: { actor: string };
  /** The bookkeeper stopped the files by link: no actor. */
  bookkeeper_email_stopped: Record<string, never>;
  /** An erasure ran over this line: one word, nothing about the person (`src/features/records/anonymize/`). */
  redacted: Record<string, never>;
  /** The demo's own history: desk work the seeded shop shows; never written by `src/app`. */
  demo_charter_confirmed: { actor: string };
  demo_second_dive_moved: { actor: string };
  demo_tanks_counted: { actor: string };
  demo_crew_briefed: { actor: string };
  demo_deposit_taken: { actor: string; diver: string };
  demo_release_sent: { actor: string; diver: string };
  demo_release_returned: { actor: string; diver: string };
  demo_card_checked: { actor: string; diver: string };
  demo_kit_reserved: { actor: string; diver: string };
  demo_called_about_time: { actor: string; diver: string };
  demo_moved_to_second_boat: { actor: string; diver: string };
  demo_briefing_walked: { actor: string; diver: string };
  demo_balance_taken: { actor: string; diver: string };
  demo_driving_noted: { actor: string; diver: string };
  demo_bcd_swapped: { actor: string; diver: string };
  demo_nitrox_logged: { actor: string; diver: string };
  demo_own_computer_confirmed: { actor: string; diver: string };
  demo_paper_card_reminded: { actor: string; diver: string };
};

export type ActivityCode = keyof ActivityParamShapes;

/** A code and exactly its names, as a union so a missing name is a compile error. */
export type ActivityEntry = {
  [Code in ActivityCode]: { code: Code; params: ActivityParamShapes[Code] };
}[ActivityCode];

/** Every code, for the guard tests that hold the union and the bundles together. */
export const ACTIVITY_CODES = [
  "counter_check_in",
  "counter_check_in_undone",
  "note_added",
  "note_deleted",
  "note_restored",
  "card_restored",
  "booking_removed",
  "booking_restored",
  "booking_no_show",
  "booking_no_show_undone",
  "booking_no_show_undo_refused",
  "boarding_observation_dismissed",
  "participant_type_changed",
  "course_form_medical_changed",
  "training_dive_marked",
  "training_dive_cleared",
  "booking_no_show_boarded",
  "booking_no_show_missing_after_dive",
  "booking_turned_away",
  "identity_confirmed",
  "identity_split",
  "identity_split_off",
  "identity_repointed",
  "identity_repointed_off",
  "identity_repointed_onto",
  "crew_assigned",
  "crew_removed",
  "blowout_called",
  "incident_report_filed",
  "incident_report_addendum_added",
  "incident_draft_discarded",
  "incident_legal_hold_set",
  "incident_legal_hold_released",
  "missing_diver_alert_raised",
  "missing_diver_found",
  "dive_not_made",
  "dive_not_made_undone",
  "seat_added",
  "seat_added_from_trip_link",
  "departure_offered",
  "rider_added_at_dock",
  "seat_moved_away",
  "seat_moved_here",
  "departure_note_sent",
  "booking_link_requested",
  "seat_claimed",
  "seat_self_cancelled",
  "seat_self_refunded",
  "seat_holder_cancelled",
  "seat_holder_refunded",
  "party_seat_self_cancelled",
  "party_seat_self_refunded",
  "medical_clearance_opened",
  "diver_medical_form_opened",
  "medical_diver_form_accepted",
  "medical_diver_form_not_used",
  "medical_answered_by_earlier_letter",
  "medical_answers_read",
  "scheduled_backup_medical_answers",
  "scheduled_backup_holds_medical_answers",
  "waiver_seal_acknowledged",
  "waiver_counter_code_shown",
  "waiver_counter_guardian_confirmed",
  "waiver_link_copied",
  "waiver_answers_after_signing",
  "medical_alert_read",
  "medical_alert_saved_offline",
  "medical_alert_printed",
  "diver_merge_import_set_aside",
  "medical_alert_emergency_read",
  "date_of_birth_cleared_as_adult",
  "record_exported",
  "drysuit_experience_recorded",
  "drysuit_experience_cleared",
  "dispute_sheet_printed",
  "integration_backfill_sent",
  "running_late_from_message",
  "order_refunded",
  "purchase_recorded",
  "local_order_opened",
  "local_order_voided",
  "course_followup_claimed",
  "course_followup_released",
  "order_paid_cash",
  "order_paid_card_machine",
  "order_paid_room_charge",
  "counter_payment_not_recorded",
  "counter_payment_not_recorded_paid_online",
  "paid_after_close_refunded",
  "seat_refunded",
  "seat_payment_kept",
  "payment_waived",
  "payment_marked_refunded",
  "payment_balance_written_off",
  "party_marked_paid",
  "dashboard_refund_matched",
  "payment_hold_handled",
  "departure_added",
  "series_added",
  "departure_moved",
  "departure_boat_changed",
  "session_level_followed_course",
  "departure_copied",
  "departure_deleted",
  "departure_retitled_by_erasure",
  "series_cancelled",
  "departure_called_off_automatically",
  "review_replied",
  "review_reply_edited",
  "review_reply_deleted",
  "shore_alert_contact_set",
  "boat_papers_changed",
  "shore_alert_contact_changed",
  "shore_alert_contact_cleared",
  "shore_alert_contact_stopped",
  "bookkeeper_email_set",
  "bookkeeper_email_changed",
  "bookkeeper_email_cleared",
  "bookkeeper_email_vouched",
  "bookkeeper_email_stopped",
  "redacted",
  "demo_charter_confirmed",
  "demo_second_dive_moved",
  "demo_tanks_counted",
  "demo_crew_briefed",
  "demo_deposit_taken",
  "demo_release_sent",
  "demo_release_returned",
  "demo_card_checked",
  "demo_kit_reserved",
  "demo_called_about_time",
  "demo_moved_to_second_boat",
  "demo_briefing_walked",
  "demo_balance_taken",
  "demo_driving_noted",
  "demo_bcd_swapped",
  "demo_nitrox_logged",
  "demo_own_computer_confirmed",
  "demo_paper_card_reminded",
] as const satisfies readonly ActivityCode[];

/** What an erased line becomes. One statement in the erasure transaction sets both. */
export const ACTIVITY_REDACTED = {
  code: "redacted",
  params: {},
} as const satisfies ActivityEntry;

/** Whether a stored value is a code this build knows; a newer build's code renders an honest fallback. */
export function isActivityCode(value: string): value is ActivityCode {
  return isOneOf(ACTIVITY_CODES, value);
}

/** The stored names as a flat string map; `jsonb` is read defensively so one bad line never takes a page down. */
export function activityParams(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") params[key] = value;
  }
  return params;
}

/**
 * Desk-only lines for the catch-up strip, never trail lines (`onTheTrail`): no names, kept 30 days
 * (`DESK_LINE_RETENTION_DAYS`), and allowed no actor by the table's check.
 */
const DESK_ONLY_KINDS = {
  desk_running_late: "running_late",
  desk_seat_released: "seat_released",
  desk_seat_turned_away: "seat_turned_away",
  desk_balance_owed: "balance_owed",
  desk_gear_changed: "gear_changed",
  desk_pickup_set: "pickup_set",
  desk_help_request: "help_request",
  desk_meeting_point: "meeting_point",
  desk_plan_changed: "plan_changed",
} as const satisfies Record<`desk_${string}`, CatchUpKind>;

export type DeskOnlyCode = keyof typeof DESK_ONLY_KINDS;

/** Every desk-only code, for the table's checks, the trail filter and retention. */
export const DESK_ONLY_CODES: readonly DeskOnlyCode[] = keysOf(DESK_ONLY_KINDS);

export function isDeskOnlyCode(value: string): value is DeskOnlyCode {
  return Object.hasOwn(DESK_ONLY_KINDS, value);
}

/** Trail codes the catch-up strip also reads, as the kind named here. */
const TRAIL_DESK_KINDS = {
  counter_check_in: "arrival",
  seat_added: "seat_taken",
  rider_added_at_dock: "seat_taken",
  seat_moved_here: "seat_taken",
} as const satisfies Partial<Record<ActivityCode, CatchUpKind>>;

/** The two flagged codes whose kind rides in their names; a seat moved after a turn-away feeds nothing. */
const TRAIL_DESK_KINDS_BY_PARAMS = {
  seat_moved_away: (params) => (params.turnedAway === "yes" ? null : "seat_released"),
  participant_type_changed: (params) => {
    if (params.type === "diver") return "now_diving";
    if (params.type === "snorkeler") return "now_snorkeling";
    return params.type === "rider" ? "now_riding" : null;
  },
} as const satisfies Partial<
  Record<ActivityCode, (params: Record<string, string>) => CatchUpKind | null>
>;

/** Every code the catch-up strip reads, for the `code in (…)` filter. */
export const DESK_FLAGGED_CODES: readonly string[] = [
  ...DESK_ONLY_CODES,
  ...Object.keys(TRAIL_DESK_KINDS),
  ...Object.keys(TRAIL_DESK_KINDS_BY_PARAMS),
];

/** Desk-only codes that name a seat; kept only while the seat exists (`booking_id` SET NULL). */
export const DESK_SEAT_CODES: readonly DeskOnlyCode[] = DESK_ONLY_CODES.filter(
  (code) => code !== "desk_meeting_point" && code !== "desk_plan_changed",
);

/** The codes whose every line feeds `kind`, for `rosterStillSaysIt`. */
export function deskCodesFeeding(kind: CatchUpKind): string[] {
  return [
    ...DESK_ONLY_CODES.filter((code) => DESK_ONLY_KINDS[code] === kind),
    ...Object.entries(TRAIL_DESK_KINDS)
      .filter(([, feeds]) => feeds === kind)
      .map(([code]) => code),
  ];
}

/** Which catch-up sentence a stored line feeds, or null. */
export function catchUpKind(code: string, rawParams: unknown): CatchUpKind | null {
  if (isDeskOnlyCode(code)) return DESK_ONLY_KINDS[code];
  if (isOneOf(keysOf(TRAIL_DESK_KINDS), code)) return TRAIL_DESK_KINDS[code];
  if (!isOneOf(keysOf(TRAIL_DESK_KINDS_BY_PARAMS), code)) return null;
  const feeds: (params: Record<string, string>) => CatchUpKind | null =
    TRAIL_DESK_KINDS_BY_PARAMS[code];
  return feeds(activityParams(rawParams));
}
