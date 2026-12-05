import type { BoardingObservationConflict } from "@/lib/boarding/boarding-observations";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import type { CatchUpKind } from "@/lib/day/catch-up";
import type { CourseAdmissionRefusal } from "@/lib/training/course-admission";

/**
 * **What the shop's trail can say** — the closed set of things an
 * `activity_events` row records, and the names each one needs.
 *
 * Every row used to carry its own sentence, in English, built in `src/db` and
 * printed verbatim. That broke the rule this module exists to restore
 * (`.claude/rules/domain.md`: the data layer returns codes, never sentences),
 * and the guard that enforces it could not see the breach, because every one of
 * those sentences interpolated a name and `looksLikeCopy` skipped anything
 * interpolated (issue #1655). The consequence a shop met was simpler than the
 * rule: the whole trail read English whatever language the staffer had chosen,
 * on a surface a Spanish-speaking shop reads all day.
 *
 * So a row now holds a **code** and the **names** it needs, and the words are
 * picked where the trail is rendered — `src/i18n/activity-labels.ts` over the
 * `activity` staff namespace, the same shape as every other coded outcome in
 * the product.
 *
 * **The set is closed on purpose.** A writer that needs a sentence this file
 * does not have adds a code here and a line to both bundles, which is a
 * reviewable act. The alternative — one code carrying free text — is the hole
 * the old `message` column was, wearing a different name.
 */

/**
 * The parameters each code needs, by name.
 *
 * Values are **names as recorded at the time**, not ids: the trail is history,
 * and a line saying who did what in March should keep saying it after the
 * person is renamed. That is also why erasure has to reach in here — see
 * {@link ACTIVITY_REDACTED} and `src/features/records/anonymize.ts`.
 */
/**
 * **Why the system, not a person, wrote a line.** Stored in
 * `activity_events.system_reason` when there is no actor. Only reasons with a
 * writer are listed: `minimum_not_met` is the hourly rule that cancels a
 * departure short of its minimum head count; `shore_contact_stopped` is the shore
 * contact stopping roll-call alerts from the link in an email, with no account
 * behind it; `bookkeeper_stopped` is the bookkeeper stopping the month-end
 * files the same way (security review N1); `scheduled_backup` is the weekly
 * backup to the shop's own storage carrying divers' medical answers (#3871).
 * (The nightly series roll only adds dates and cancels none, so it has no
 * reason here.)
 */
export const SYSTEM_REASONS = [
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
  /** A deleted note was put back by its Undo, the same row (issue #3701). */
  note_restored: { actor: string; diver: string };
  /**
   * A card a staffer deleted was put back by its Undo (issue #3701): the same
   * row, in the review state it had, so it clears the gates it cleared before.
   * Written so the shop can see who put a card back.
   */
  card_restored: { actor: string; diver: string; cardType: "level" | "specialty" | "nitrox" };
  /**
   * A staffer attested that a booking flagged `identity_unconfirmed` really is
   * the diver it was attached to, **on the trip roster**. The trail is what
   * makes that tap safe: it hands a stranger a matched diver's waiver, cards
   * and prepaid dives, and every staff role can make it (`src/db/bookings/bookings/`,
   * `confirmBookingIdentity`).
   */
  identity_confirmed: { actor: string; diver: string };
  /**
   * …or answered "not the same person": the seat became a new diver of its
   * own, named `diver` (`splitBookingIdentity`). On the departure.
   */
  identity_split: { actor: string; diver: string };
  /** The same split, on the record the seat left; `diver` is that record's name. */
  identity_split_off: { actor: string; diver: string };
  /**
   * …or answered "another diver on file": the held seat moved to the shop's
   * other record with the same name and **stays held** (issue #2129,
   * `repointHeldBooking`). On the departure; `diver` is the booked-as name.
   */
  identity_repointed: { actor: string; diver: string };
  /** The same move, on the record the seat left; `diver` is that record's name. */
  identity_repointed_off: { actor: string; diver: string };
  /** The same move, on the record the seat now waits on; `diver` is that record's name. */
  identity_repointed_onto: { actor: string; diver: string };
  /**
   * Two records were merged into one, on the record kept: `diver` is its name
   * after the merge, `merged` the name the other record carried
   * (`mergeDiverRecords`). The merged record's own lines stay on it.
   */
  diver_merged: { actor: string; diver: string; merged: string };
  /**
   * A merge set aside an imported release that was newer than an uncleared
   * medical referral on the kept record, so the hold still governs (issue
   * #3815). `diver` is the kept record's name, `merged` the other's.
   */
  diver_merge_import_set_aside: { actor: string; diver: string; merged: string };
  /** A seat was taken off a departure. */
  booking_removed: { actor: string; diver: string };
  /** …and put back. */
  booking_restored: { actor: string; diver: string };
  /**
   * A staffer recorded that a diver never turned up. The tap is also the seat
   * release (issue #1209), so the trail is the only record of who released it
   * and when — the question asked when somebody else is sitting in that seat.
   */
  booking_no_show: { actor: string; diver: string };
  /** …and took it back, which puts the diver back on the expected list. */
  booking_no_show_undone: { actor: string; diver: string };
  /**
   * …or tried to and could not, because the seat was already gone.
   *
   * The only refusal in the product that gets a line of its own, and it earns
   * it: the release was real, so by the time somebody taps Undo the seat may
   * have been sold to the diver who was waiting for it, or the session may have
   * filled back up to its instructor ratio. What is left is a staffer at a desk
   * with a diver in front of them who cannot get back on, and until this code
   * existed that moment was recorded nowhere at all — the mark was on the trail,
   * the attempt to take it back was not, and the shop reconciling the departure
   * afterwards could only see that somebody was written off.
   *
   * `reason` is which limit refused, because each asks for a different next
   * act: a sold seat means find the diver another boat, a full ratio or an
   * unstaffed session means find the session an instructor, and a missing
   * card or an age under the course's means the student cannot take this
   * session (issues #3769, #3686).
   */
  booking_no_show_undo_refused: {
    actor: string;
    diver: string;
    reason: "trip_full" | "divers_full" | CourseAdmissionRefusal | BoardingObservationConflict;
  };
  /**
   * A staffer set aside a dock sighting that could not take its seat back
   * (issue #4474): the diver went home, was moved by hand, or the tap was a
   * mistake. The seat stays released.
   */
  boarding_observation_dismissed: { actor: string; diver: string };
  /**
   * A staffer changed what a seated person is doing aboard (ADR
   * 20261007-participant-types): diving, snorkeling or riding along. Recorded
   * because the answer decides which gates the seat is asked to clear.
   */
  participant_type_changed: {
    actor: string;
    diver: string;
    from: "diver" | "snorkeler" | "rider";
    type: "diver" | "snorkeler" | "rider";
    certCheck: "none" | "cleared" | "overridden";
    cleared: string;
    atSea: "yes" | "no";
  };
  /**
   * A staffer marked a course form as a medical statement the boarding gate
   * holds, or took the mark off (issue #2337). The mark is not part of the
   * words, so it writes no version and asks no student to sign again; this line
   * is its whole history. `marked` is `yes` when it went on, `no` when it came off.
   */
  course_form_medical_changed: { actor: string; form: string; marked: "yes" | "no" };
  /**
   * A staffer marked a seat on an ordinary departure as a training dive for
   * the diver's course (issue #2275), so the seat is asked the course's forms.
   */
  training_dive_marked: { actor: string; diver: string; course: string };
  /**
   * …or cleared the mark. `formsOwed` is `yes` when forms were still owed (or
   * the mark no longer stood): clearing it then relaxed a boarding block.
   */
  training_dive_cleared: { actor: string; diver: string; course: string; formsOwed: "yes" | "no" };
  /**
   * …or the crew boarded them anyway, which takes it back at the rail. Its own
   * line rather than the undo above, because it says something the undo does
   * not: the boat carried somebody the desk had written off, which is exactly
   * what an owner reconciling a full departure needs to see.
   */
  booking_no_show_boarded: { actor: string; diver: string };
  /**
   * …or the crew reported them **not back aboard after a dive**, which also
   * takes the seat back — a diver who did not come back is one who sailed. Its
   * own line rather than the boarding above, because at 18:00 the two say
   * opposite things about where the person is: one was carried and walked off,
   * the other is who the day is still looking for.
   */
  booking_no_show_missing_after_dive: { actor: string; diver: string };
  /**
   * The desk saw a diver readiness would not board and turned them away, which
   * frees the seat as a no-show does (safety sheet 2026-10-15, item 6; H-20261015-who-may-turn-someone).
   * Its own line, never `booking_no_show`'s: "did not arrive" about somebody
   * the desk stood in front of is the record an insurer would misread.
   * `reason` is a category from the seat's own blockers, never the evidence.
   */
  booking_turned_away: { actor: string; diver: string; reason: TurnAwayReason };
  /** Somebody was put on the crew for a departure. */
  crew_assigned: { actor: string; crew: string };
  /** …or taken off it. */
  crew_removed: { actor: string; crew: string };
  /** The weather called the day off. */
  blowout_called: { actor: string };
  /**
   * **An incident report was filed** on this departure (ADR
   * 20261012-incident-reports), or an addendum added to one. The actor only:
   * who was hurt and what happened stay in the report, behind its own gate.
   */
  incident_report_filed: { actor: string };
  incident_report_addendum_added: { actor: string };
  incident_draft_discarded: { actor: string };
  incident_legal_hold_set: { actor: string };
  incident_legal_hold_released: { actor: string };
  /**
   * "Missing diver, alert owners now" from the roll call, and the diver found
   * (issue #2694). The actor only, as for the report itself.
   */
  missing_diver_alert_raised: { actor: string };
  missing_diver_found: { actor: string };
  /** A planned dive the crew recorded not made, and its undo (issue #4681). */
  dive_not_made: { actor: string; dive: string };
  dive_not_made_undone: { actor: string; dive: string };
  /** A staffer seated a diver. */
  seat_added: { actor: string; diver: string };
  /** …by a diver, for a friend, from their own trip link (the actor is the lead). */
  seat_added_from_trip_link: { actor: string; diver: string };
  /** A staffer emailed a diver an invitation to this departure (the counter's "another day"). */
  departure_offered: { actor: string; diver: string };
  /**
   * …as a rider who turned up at the boat unrostered (batch 4, D6): the crew
   * added them from the manifest, so the line says where it happened.
   */
  rider_added_at_dock: { actor: string; diver: string };
  /**
   * A staffer moved a diver's seat from this departure to another (ADR
   * 20261013-staff-move-a-seat). `turnedAway` is `yes` when the seat had been
   * turned away here first: it left this roster then, so the catch-up strip
   * does not say it again.
   */
  seat_moved_away: { actor: string; diver: string; turnedAway?: "yes" };
  /** …and the departure it moved to says where it came from. */
  seat_moved_here: { actor: string; diver: string };
  /** A staffer sent one note to everyone booked on the departure (batch 4, J4). */
  departure_note_sent: { actor: string };
  /** A diver asked for their booking link again. */
  booking_link_requested: { actor: string };
  /** A diver claimed the seat somebody else had booked for them. */
  seat_claimed: { actor: string };
  /** A diver gave up their own seat from their trip-prep link, with no card refund. */
  seat_self_cancelled: { actor: string };
  /** …and the shop's cancellation window refunded them by card. */
  seat_self_refunded: { actor: string };
  /**
   * The same two acts on a seat whose identity is held for review (issue
   * #2467, #2082): whoever held the link cancelled, and the person the seat was
   * matched to on a guess is not named as the one who did.
   */
  seat_holder_cancelled: { actor: string };
  seat_holder_refunded: { actor: string };
  /** A party lead's own cancel took an unclaimed seat they booked with it (batch 6 item 10). */
  party_seat_self_cancelled: { actor: string; diver: string };
  /** …and the shop's cancellation window refunded that seat by card. */
  party_seat_self_refunded: { actor: string; diver: string };
  /** A staffer opened a diver's physician's evaluation. */
  medical_clearance_opened: { actor: string; diver: string };
  /** A staffer opened the signed doctor's form a diver sent from the doctor's page (issue #2797). */
  diver_medical_form_opened: { actor: string; diver: string; record?: string };
  /** A staffer accepted the form a diver sent as the physician's evaluation (issue #2797). */
  medical_diver_form_accepted: { actor: string; diver: string; record?: string };
  /** A staffer did not use the form a diver sent, and it was deleted (issue #2797). */
  medical_diver_form_not_used: { actor: string; diver: string; record?: string };
  /**
   * A physician's answer was recorded from a letter dated before the referral it
   * answers (issue #2616): the letter's date, the earlier referral it was written
   * for (its signing day and id), the later referral's signing day and id, and
   * which way the physician answered. The ids are the audit; the sentence names
   * the days.
   */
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
  /**
   * The owner queued a connected ledger's earlier checkouts (#2606). Names the
   * provider, how many events went into the queue and the start day; no ids,
   * no diver.
   */
  integration_backfill_sent: { actor: string; provider: string; count: string; since: string };
  /** An owner or manager read a diver's full medical questionnaire (issue #2157). */
  medical_answers_read: { actor: string; diver: string };
  /**
   * A scheduled backup to the shop's own storage carried divers' medical
   * answers (#3871, Aaron's option b): one shop line per run, with how many
   * divers' answers it held. No actor; the system reason is `scheduled_backup`.
   */
  scheduled_backup_medical_answers: { count: string; delivery: string };
  /**
   * The first scheduled backup that held this diver's medical answers, on
   * their trail once (#3871): the standing fact, said once, rather than a
   * weekly line burying the reads a person made.
   */
  scheduled_backup_holds_medical_answers: { diver: string };
  /**
   * An owner or manager recorded that they looked into a release whose seal
   * reads broken, with a note (#3891). The nightly check stops counting that
   * release while it stays as they saw it; co-owners see who quietened it.
   */
  waiver_seal_acknowledged: { actor: string; diver: string };
  /**
   * A staffer showed a counter QR for the diver's release (security review
   * S2, attacker review S2): the code can sign as the diver, so who showed it
   * is on the diver's trail.
   */
  waiver_counter_code_shown: { actor: string; diver: string };
  /**
   * A staffer confirmed a parent or guardian was at the counter to co-sign a
   * minor's release before showing its code (issue #3986).
   */
  waiver_counter_guardian_confirmed: { actor: string; diver: string };
  /**
   * A staffer took Copy link on a release with no seat (issue #3983): the
   * URL can sign as the diver, for every seat they hold, so who took it is on
   * the diver's trail, as a counter QR is.
   */
  waiver_link_copied: { actor: string; diver: string };
  /**
   * Answers came in through a door after the release was already signed
   * through another (issue #4044): they were not saved, and the desk hears it
   * here. The diver is the actor; nobody on staff did it.
   */
  waiver_answers_after_signing: { actor: string; diver: string };
  /**
   * A staffer read a diver's medical alert for the crew, on a manifest they
   * crew or on the signed record (issue #2960). Never written offline.
   */
  medical_alert_read: { actor: string; diver: string; departure?: string };
  /**
   * A permitted reader saved a departure's copy for offline with the medical
   * alerts' words in it (issue #2960, H-20261023-medical-alert-for-the amendment): one line per diver on
   * that departure, written by the server when it hands the words out.
   * Opening the copy at sea writes nothing more.
   */
  medical_alert_saved_offline: { actor: string; diver: string; departure?: string };
  /**
   * An owner or manager printed a departure's packet with the medical alerts'
   * words on it (issue #2990): one line per diver whose words went on the
   * sheet, written by the server when it produced the print. Every print is
   * its own line: each one is another sheet.
   */
  medical_alert_printed: { actor: string; diver: string; departure?: string };
  /**
   * A staffer the crew rule refuses opened a diver's medical alert in an
   * emergency on the day of the departure (issue #2990). `actor` is the
   * reader. Never de-duplicated: every emergency read is its own line, and the
   * owner's Monday email lists last week's.
   */
  medical_alert_emergency_read: { actor: string; diver: string; departure?: string };
  /**
   * A staffer cleared a diver's stored date of birth by answering "They're 18
   * or older" (issue #2167). On the trail, because a date typed later drops
   * the record's own answer columns and must not drop who said it.
   */
  date_of_birth_cleared_as_adult: { actor: string; diver: string };
  /** A staffer downloaded a diver's own record. */
  record_exported: { actor: string; diver: string };
  drysuit_experience_recorded: { actor: string; diver: string };
  drysuit_experience_cleared: { actor: string; diver: string };
  /** A staffer opened a seat's dispute sheet, which leaves the shop (#2390). */
  dispute_sheet_printed: { actor: string; diver: string };
  /**
   * A staffer marked a diver running late from a message they wrote (UX
   * review 2026-10-13, item 19), so the roster's "said {time}" has a name
   * behind it that is not the diver's own tap.
   */
  running_late_from_message: { actor: string; diver: string };
  /**
   * **Money a staffer decided about**, below — the lines the shop's activity
   * log (`src/db/day/shop-activity.ts`) exists to answer "who refunded this?"
   * with. Nothing recorded the person behind any of them before: the payment
   * trail (`booking_payment_events`) and the order row hold what moved, never
   * who moved it.
   *
   * A staff order refunded through Stripe, whole or in part. No diver name:
   * the order is the line's object (`activity_events.order_id`), and its
   * customer's name lives on that row, where an erasure scrubs it.
   */
  order_refunded: { actor: string };
  purchase_recorded: { actor: string };
  local_order_opened: { actor: string };
  local_order_voided: { actor: string };
  course_followup_claimed: { actor: string };
  course_followup_released: { actor: string };
  /**
   * A staffer recorded an open invoice as paid over the counter, in cash or on
   * the shop's card machine (`recordPaymentOnOpenOrder`), or a bench ticket as
   * paid at pickup. Stripe stops asking for an invoice settled this way and
   * cannot un-pay it, so the person behind it is worth a line. One code per
   * method, so the sentence says how without a word passed in English.
   */
  order_paid_cash: { actor: string };
  order_paid_card_machine: { actor: string };
  /** Charged to a resort guest's room (fifth-loop ideas, item 57). */
  order_paid_room_charge: { actor: string };
  /**
   * A held counter payment that recorded nothing when its hold ended (issue
   * #3030): the order was no longer open. The actor is the tapper, whose
   * drawer holds money no record matches.
   */
  counter_payment_not_recorded: { actor: string };
  /** The same, because the diver paid the invoice online inside the hold. */
  counter_payment_not_recorded_paid_online: { actor: string };
  /**
   * Money a card paid on a checkout DiveDay had already closed, sent back from
   * the Orders index (issue #2335). On the departure the checkout was for.
   */
  paid_after_close_refunded: { actor: string };
  /** A removed seat's payment was refunded by card, inside the shop's window. */
  seat_refunded: { actor: string; diver: string };
  /** A seat was marked waived: a free place, the shop's call. */
  payment_waived: { actor: string; diver: string };
  /** A seat was marked refunded without moving money through DiveDay. */
  payment_marked_refunded: { actor: string; diver: string };
  /**
   * A seat was marked Paid on less than it owed, or on nothing past a hand
   * deposit: the rest of the fare written off, the shop's call (batch 6).
   */
  payment_balance_written_off: { actor: string; diver: string };
  /**
   * A seat took its share of one payment for a whole party (issue #2605),
   * one line per seat. The amount is on the payment trail; this says who took it.
   */
  party_marked_paid: { actor: string; diver: string };
  /**
   * A staffer matched a refund made in the Stripe dashboard on a party's
   * checkout to this seat (issue #2293). The amount is on the payment trail.
   */
  dashboard_refund_matched: { actor: string; diver: string };
  /**
   * **Who changed the board**: the schedule builder's four acts, which wrote
   * no actor anywhere until the activity log asked. Each is recorded on the
   * departure it changed; a repeating departure is one line, on its first
   * instance, rather than one per week it repeats.
   */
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
  /**
   * An erasure renamed a departure that carried the erased diver's name
   * (issue #2315). No longer written (owner, 2026-11-01); kept so past lines
   * still read. The actor is the staffer who ran the erasure.
   */
  departure_retitled_by_erasure: { actor: string };
  /**
   * The departure came off the board with the rest of its repeating run
   * ("Cancel every upcoming date"), through the blow-out cascade.
   */
  series_cancelled: { actor: string };
  /**
   * **The system called the departure off on its own** (issue #2539): no
   * person did it, so the line has no actor (`activity_events.actor_person_id`
   * is null and `system_reason` says why) and `reason` is that same code, for
   * the sentence. Written beside the crew notice and the divers' mail by the
   * rule that made the call (`src/db/trips/trips-minimum.ts`).
   */
  departure_called_off_automatically: { reason: SystemReason };
  /**
   * **The shop answered a review in public** (batch 4, K2): wrote the reply
   * under it, changed it, or took it down. Filed on the departure the review
   * is about, and naming no reviewer, like the moderation lines beside it.
   */
  review_replied: { actor: string };
  review_reply_edited: { actor: string };
  review_reply_deleted: { actor: string };
  /**
   * **Who set the shore contact's alert address** (H-20261014-stale-roll-call-recipients security review):
   * the address roll-call alerts go to outside the shop's accounts, added,
   * replaced or removed. Shop-level lines; no address in them, so an erasure
   * has nothing here to reach.
   */
  shore_alert_contact_set: { actor: string };
  /**
   * **A boat's certificate limit or paper date changed** (records review 2):
   * the staffer, the boat's name, which field (`BOAT_PAPER_FIELDS`) and both
   * values as written ("none" when not recorded). One line per field.
   * Shop-level; no diver in it.
   */
  boat_papers_changed: { actor: string; boat: string; field: string; from: string; to: string };
  shore_alert_contact_changed: { actor: string };
  shore_alert_contact_cleared: { actor: string };
  /**
   * **The shore contact stopped the alerts themselves**, with the link in one
   * (H-20261014-stale-roll-call-recipients re-review). No account did it, so the line names nobody: the one
   * row in `activity_events` with no actor (the table's check allows it for
   * this code only).
   */
  shore_alert_contact_stopped: Record<string, never>;
  /**
   * **Who set the bookkeeper's month-end address** (item 35, security review
   * F1): the address a month of diver names and money leaves the shop for,
   * added, replaced or removed. Shop-level lines with no address in them.
   */
  bookkeeper_email_set: { actor: string };
  bookkeeper_email_changed: { actor: string };
  bookkeeper_email_cleared: { actor: string };
  /**
   * The same address saved again by someone other than its setter, who now
   * stands behind it (security review F1, second pass): it can restart files
   * held because the old setter lost access, so it is never silent.
   */
  bookkeeper_email_vouched: { actor: string };
  /** The bookkeeper stopped the files with the link in one (N1): no actor. */
  bookkeeper_email_stopped: Record<string, never>;
  /**
   * An erasure ran over this line.
   *
   * A code rather than a blanked payload, so the row reads the same way it
   * always has — one word, no verb, nothing about the person who asked to be
   * forgotten. See `src/features/records/anonymize.ts`.
   */
  redacted: Record<string, never>;
  /**
   * **The demo's own history**, below.
   *
   * These are the lines the seeded shop shows a visitor: work a real dive shop
   * does at a desk and DiveDay does not record for itself. They are codes for
   * the same reason the rest are — the demo is the surface an evaluating shop
   * reads all day, and a Spanish-speaking one should not have to read its trail
   * in English to decide whether to buy. Nothing in `src/app` writes them.
   */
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

/**
 * A code and exactly the names it needs — the shape a writer hands the table
 * and a renderer reads back.
 *
 * Written as a discriminated union rather than `{ code: ActivityCode; params:
 * Record<string, string> }` so a writer that forgets `diver` is a compile
 * error at the call site rather than an empty gap in a sentence on a shop's
 * screen.
 */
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
  "payment_waived",
  "payment_marked_refunded",
  "payment_balance_written_off",
  "party_marked_paid",
  "dashboard_refund_matched",
  "departure_added",
  "series_added",
  "departure_moved",
  "departure_boat_changed",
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

/**
 * Whether a stored value is a code this build knows.
 *
 * The column is text rather than an enum — a new code should not need a
 * migration — so a row written by a newer build and read by an older one is
 * possible in the seconds a deploy takes. The renderer answers that with the
 * one sentence it can honestly write rather than a crash or a raw code on
 * screen; see `src/i18n/activity-labels.ts`.
 */
export function isActivityCode(value: string): value is ActivityCode {
  return (ACTIVITY_CODES as readonly string[]).includes(value);
}

/**
 * The names in an entry, as stored: a flat map of strings.
 *
 * The column is `jsonb` and Postgres will hand back whatever was written, so
 * the renderer reads through this rather than trusting the type. A missing name
 * renders as an empty placeholder, which is a gap in a sentence — bad, but
 * bounded, and better than a thrown error taking a whole page down over one
 * line of history.
 */
export function activityParams(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") params[key] = value;
  }
  return params;
}

/**
 * **Who may read a line** (issue #2701, the #1202 disclosure boundary), stored
 * in `activity_events.audience`. `staff` lines are read by staff surfaces only;
 * a diver-facing surface reads `diver` lines and nothing else.
 */
export type ActivityAudience = "staff" | "diver";

/**
 * The codes a diver may read. **Empty on purpose**: every line this table
 * holds today is the shop's own account or the desk's handoff. A code joins
 * this list only with the diver-facing reader that prints it and a security
 * review, which is the boundary #1202 drew.
 */
export const DIVER_AUDIENCE_CODES: readonly ActivityCode[] = [];

/** The audience a recorder stores for a code: `staff` unless the code is listed above. */
export function activityAudience(code: string): ActivityAudience {
  return (DIVER_AUDIENCE_CODES as readonly string[]).includes(code) ? "diver" : "staff";
}

/**
 * **Desk-only lines** (issue #2701): what the desk did that a crew member
 * coming back to a departure needs to know and the shop's trail does not
 * record, each named for the catch-up sentence it feeds. They live in
 * `activity_events` beside the trail and are **never trail lines**: no staff
 * trail, log, export or diver surface reads them (`onTheTrail` in
 * `src/db/platform/operations.ts`), they carry no names (the subject is joined live),
 * and they are kept 30 days rather than the trail's years
 * (`DESK_LINE_RETENTION_DAYS`, `src/features/records/retention/rules.ts`).
 *
 * A desk-only line may have no actor and no system reason: a diver asking for
 * a hand on their own link, or a seat given back by a path that hands down no
 * actor. The table's check allows that for these codes only.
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
export const DESK_ONLY_CODES = Object.keys(DESK_ONLY_KINDS) as readonly DeskOnlyCode[];

export function isDeskOnlyCode(value: string): value is DeskOnlyCode {
  return Object.hasOwn(DESK_ONLY_KINDS, value);
}

/**
 * **Trail codes flagged for the desk** (issue #2701): one act, one row, read
 * by the trail as a sentence and by the catch-up strip as the kind named here.
 */
const TRAIL_DESK_KINDS = {
  counter_check_in: "arrival",
  seat_added: "seat_taken",
  rider_added_at_dock: "seat_taken",
  seat_moved_here: "seat_taken",
} as const satisfies Partial<Record<ActivityCode, CatchUpKind>>;

/**
 * The two flagged codes whose kind rides in the line's own names: a
 * participant-type change feeds the sentence for the seat's new type, and a
 * seat moved away after it was turned away feeds nothing (it left the roster
 * when the desk turned it away, and the strip said so then).
 */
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

/**
 * Every code the catch-up strip reads, desk-only and desk-flagged, for the
 * readers' `code in (…)` filter. A row outside it is never a desk line.
 */
export const DESK_FLAGGED_CODES: readonly string[] = [
  ...DESK_ONLY_CODES,
  ...Object.keys(TRAIL_DESK_KINDS),
  ...Object.keys(TRAIL_DESK_KINDS_BY_PARAMS),
];

/**
 * The desk-only codes that name a seat: every one but the two trip-wide codes
 * (a meeting point and a plan change write no booking). A booking hard-deleted
 * after one is written leaves the line with no booking (`booking_id` is SET
 * NULL), so the strip keeps these only while the seat still exists.
 */
export const DESK_SEAT_CODES: readonly DeskOnlyCode[] = DESK_ONLY_CODES.filter(
  (code) => code !== "desk_meeting_point" && code !== "desk_plan_changed",
);

/**
 * The codes whose every line feeds `kind`, for the strip's roster checks
 * (`rosterStillSaysIt`). The two read by their names feed none of the kinds
 * those checks are about.
 */
export function deskCodesFeeding(kind: CatchUpKind): string[] {
  return [
    ...DESK_ONLY_CODES.filter((code) => DESK_ONLY_KINDS[code] === kind),
    ...Object.entries(TRAIL_DESK_KINDS)
      .filter(([, feeds]) => feeds === kind)
      .map(([code]) => code),
  ];
}

/**
 * **Which catch-up sentence a stored line feeds**, or null for a line the
 * strip does not read. The one place a code is read as a desk line.
 */
export function catchUpKind(code: string, rawParams: unknown): CatchUpKind | null {
  if (isDeskOnlyCode(code)) return DESK_ONLY_KINDS[code];
  if (Object.hasOwn(TRAIL_DESK_KINDS, code)) {
    return TRAIL_DESK_KINDS[code as keyof typeof TRAIL_DESK_KINDS];
  }
  if (!Object.hasOwn(TRAIL_DESK_KINDS_BY_PARAMS, code)) return null;
  const feeds: (params: Record<string, string>) => CatchUpKind | null =
    TRAIL_DESK_KINDS_BY_PARAMS[code as keyof typeof TRAIL_DESK_KINDS_BY_PARAMS];
  return feeds(activityParams(rawParams));
}
