import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { nameOf, type ShopRow, sharedFile } from "./shared-files";

// Diver: party_lead_booking_id is deliberately not a column here: on a
// Diver: shared booking it is another diver's booking id, and it is a
// Diver: foreign key this diver has no reason to hold — see the module
// Diver: docblock's shared-row decisions.
export const BOOKINGS_CSV = sharedFile<ShopRow<"bookingRows">>({
  file: "bookings.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "trip_id", in: "shop", value: (row) => row.tripId },
    { header: "trip_title", in: "both", value: (row, { tripTitle }) => tripTitle.get(row.tripId) },
    {
      header: "trip_starts_at",
      in: "both",
      value: (row, { tripStartsAt }) => tripStartsAt.get(row.tripId),
    },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "status", in: "both", value: (row) => row.status },
    // Why the desk turned this diver away, on a released seat (H-20261015-who-may-turn-someone): a
    // category from the seat's own blockers, never the evidence. Blank on a
    // plain no-show, which is the other statement `no_show` makes. The
    // diver's own export carries it too: it is a record about them.
    { header: "turned_away_reason", in: "both", value: (row) => row.turnedAwayReason },
    // When the desk turned them away: the fact, which erasure keeps while it
    // clears the category (layer 3 review, dde-2 #4).
    { header: "turned_away_at", in: "both", value: (row) => row.turnedAwayAt },
    // Diver, snorkeler or rider (ADR 20261007-participant-types): what
    // this seat was for, and which gates it was asked to clear; and
    // what it was sold as, which differs when staff changed it.
    { header: "participant_type", in: "both", value: (row) => row.participantType },
    { header: "booked_as", in: "both", value: (row) => row.bookedAs },
    { header: "wants_nitrox", in: "both", value: (row) => row.wantsNitrox },
    { header: "conditions_briefed_at", in: "both", value: (row) => row.conditionsBriefedAt },
    // What the diver said this dive was for, and the one support they
    // asked for when they said they were easing back (ADR
    // 20260904-reef-all-the-way-down). Codes rather than words: an
    // export is the shop's own database handed back, and the sentence a
    // diver read was in whichever language they read it in.
    { header: "dive_intent", in: "both", value: (row) => row.diveIntent },
    { header: "re_entry_ask", in: "both", value: (row) => row.reEntryAsk },
    // The diver's own answer to "when did you last dive?" (ADR
    // 20260821-currency-is-what-catches-people). A statement they made
    // about themselves, on the seat they made it for — the same kind of
    // record as `dive_intent` beside it, and a shop moving its data
    // elsewhere should not have to ask every returning diver again.
    { header: "last_dived_band", in: "both", value: (row) => row.lastDivedBand },
    // The party structure a shop booked (ADR 20260804-seat-claim-links).
    // Both are real records of what happened to a seat, so both travel:
    // `party_lead_booking_id` is a booking id from this same file's `id`
    // column, and `claimed_at` sits alongside `conditions_briefed_at` as
    // another plain fact about the seat. Dropping either would let a shop
    // export a party of six and get back six unrelated singles.
    { header: "party_lead_booking_id", in: "shop", value: (row) => row.partyLeadBookingId },
    { header: "claimed_at", in: "both", value: (row) => row.claimedAt },
    { header: "group_hold_until", in: "both", value: (row) => row.groupHoldUntil },
    { header: "group_hold_expired_at", in: "both", value: (row) => row.groupHoldExpiredAt },
    // Which partner's link brought this diver. A plain
    // fact about the seat, like `claimed_at` above it — a shop that
    // exported its bookings and got them back un-credited would have
    // silently lost every partner's attribution.
    //
    // Kept here although no *page* renders it any more:
    // an export is the shop's own database handed back under the
    // strictest gate in the product, and its contract is completeness.
    // That is a different question from a staff surface presenting a
    // stranger's text as a business fact. Hostile text cannot escape a
    // CSV cell either — `csvCell`'s formula guard covers the one
    // reachable shape, a leading `-`.
    { header: "referral_source", in: "shop", value: (row) => row.referralSource },
    // **Which diver's link brought this one** (the buddy seat). A plain fact about the
    // seat, in exactly the class `party_lead_booking_id` and
    // `referral_source` above are in, so it travels with it rather
    // than in a file of its own.
    {
      header: "referred_by_booking_id",
      in: "shop",
      value: (row, { buddyReferralByBooking }) => buddyReferralByBooking.get(row.id),
    },
    // The diver's own consent to have the crew told this is a first
    // trip, or a return after a long gap. A statement
    // they made about themselves on this seat, the same kind of record
    // as `last_dived_band` above — and a shop that moved its data would
    // otherwise be asking every one of them again.
    { header: "welcome_shared_at", in: "shop", value: (row) => row.welcomeSharedAt },
    // What the same diver chose to add to the hello: a code,
    // present only while the consent above is.
    { header: "welcome_hello", in: "shop", value: (row) => row.welcomeHello },
    // The diver answering "nothing has changed" about what the shop holds
    // (ADR 20260904-reef-all-the-way-down): a statement about themselves on this seat.
    {
      header: "carried_facts_confirmed_at",
      in: "shop",
      value: (row) => row.carriedFactsConfirmedAt,
    },
    // "Running late": a statement the diver made, so it is theirs.
    { header: "running_late_at", in: "both", value: (row) => row.runningLateAt },
    {
      header: "cancellation_refund_owed_at",
      in: "shop",
      value: (row) => row.cancellationRefundOwedAt,
    },
    {
      header: "cancellation_refund_owed_reason",
      in: "shop",
      value: (row) => row.cancellationRefundOwedReason,
    },
    {
      header: "cancellation_refund_owed_by",
      in: "shop",
      value: (row) => row.cancellationRefundOwedBy,
    },
    // The booker's "Under 18": it asked for the guardian's co-signature, so it travels with it.
    { header: "minor_declared_at", in: "both", value: (row) => row.minorDeclaredAt },
    { header: "declared_age", in: "both", value: (row) => row.declaredAge },
    // The instructor's own words to this student, and who wrote them
    //. The student read it on their recap; a
    // shop moving its data takes the sentence with it.
    { header: "course_next_step", in: "shop", value: (row) => row.courseNextStep },
    { header: "course_next_step_at", in: "shop", value: (row) => row.courseNextStepAt },
    {
      header: "course_next_step_by_person_id",
      in: "shop",
      value: (row) => row.courseNextStepByPersonId,
    },
    // The tick that this student finished the course's learning
    // materials, and who ticked it (ADR 20261008-course-learning-materials).
    { header: "course_materials_done_at", in: "shop", value: (row) => row.courseMaterialsDoneAt },
    {
      header: "course_materials_done_by_person_id",
      in: "shop",
      value: (row) => row.courseMaterialsDoneByPersonId,
    },
    // Private staff ownership, not a student’s completion evidence.
    {
      header: "course_followup_by_person_id",
      in: "shop",
      value: (row) => row.courseFollowupByPersonId,
    },
    { header: "course_followup_at", in: "shop", value: (row) => row.courseFollowupAt },
    { header: "course_followup_revision", in: "shop", value: (row) => row.courseFollowupRevision },
    // A referral student: who marked the seat, and who
    // collected the referral form and the eLearning record, and when.
    { header: "referred_in_at", in: "shop", value: (row) => row.referredInAt },
    { header: "referred_in_by_person_id", in: "shop", value: (row) => row.referredInByPersonId },
    { header: "referral_form_at", in: "shop", value: (row) => row.referralFormAt },
    {
      header: "referral_form_by_person_id",
      in: "shop",
      value: (row) => row.referralFormByPersonId,
    },
    { header: "referral_record_at", in: "shop", value: (row) => row.referralRecordAt },
    {
      header: "referral_record_by_person_id",
      in: "shop",
      value: (row) => row.referralRecordByPersonId,
    },
    // A training mark: the course seat this charter seat's dive counted
    // toward, who marked it, and a clear made with course forms owed
    //. The forms themselves stay on the enrollment.
    {
      header: "training_enrollment_booking_id",
      in: "shop",
      value: (row) => row.trainingEnrollmentBookingId,
    },
    // Staff plan, not a record of the underwater group.
    {
      header: "training_plan_instructor_person_id",
      in: "shop",
      value: (row) => row.trainingPlanInstructorPersonId,
    },
    {
      header: "training_plan_by_person_id",
      in: "shop",
      value: (row) => row.trainingPlanByPersonId,
    },
    {
      header: "training_plan_instructor_name",
      in: "diver",
      value: (row, { trainingPlanStaffName }) =>
        nameOf(trainingPlanStaffName, row.trainingPlanInstructorPersonId),
    },
    {
      header: "training_plan_by_name",
      in: "diver",
      value: (row, { trainingPlanStaffName }) =>
        nameOf(trainingPlanStaffName, row.trainingPlanByPersonId),
    },
    { header: "training_plan_at", in: "both", value: (row) => row.trainingPlanAt },
    { header: "fly_safe_acknowledged_at", in: "shop", value: (row) => row.flySafeAcknowledgedAt },
    {
      header: "fly_safe_acknowledged_by_person_id",
      in: "shop",
      value: (row) => row.flySafeAcknowledgedByPersonId,
    },
    { header: "training_marked_at", in: "shop", value: (row) => row.trainingMarkedAt },
    {
      header: "training_marked_by_person_id",
      in: "shop",
      value: (row) => row.trainingMarkedByPersonId,
    },
    { header: "training_cleared_at", in: "shop", value: (row) => row.trainingClearedAt },
    {
      header: "training_cleared_by_person_id",
      in: "shop",
      value: (row) => row.trainingClearedByPersonId,
    },
    { header: "training_cleared_reason", in: "shop", value: (row) => row.trainingClearedReason },
    // Where to collect the diver, and their lunch preference:
    // statements the diver made, so they are theirs as well.
    { header: "hotel_pickup_location", in: "both", value: (row) => row.hotelPickupLocation },
    { header: "dietary_note", in: "both", value: (row) => row.dietaryNote },
    { header: "pickup_time", in: "shop", value: (row) => row.pickupTime },
    {
      header: "payment_status",
      in: "both",
      value: (row, { paymentByBooking }) => paymentByBooking.get(row.id)?.status ?? "unpaid",
    },
    {
      header: "payment_amount_cents",
      in: "both",
      value: (row, { paymentByBooking }) => paymentByBooking.get(row.id)?.amountCents,
    },
    {
      header: "payment_currency",
      in: "both",
      value: (row, { paymentByBooking }) => paymentByBooking.get(row.id)?.currency,
    },
    {
      header: "payment_provider",
      in: "both",
      value: (row, { paymentByBooking }) => paymentByBooking.get(row.id)?.provider,
    },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: { rows: ({ bookingRows }) => bookingRows, note: EXPORT_FILE_NOTES["bookings.csv"] },
  diver: {
    rows: ({ bookingRows }) => bookingRows,
    note: "Every booking this diver has held at this shop, with its current payment state.",
  },
});

/**
 * **Everyone who wanted a seat**, every scope in one file (ADR
 * 20261017-one-interest-with-a-scope; H-20260730-evidence-retention-period-deletion's portability promise holds, the file set
 * changed). `scope` says what the row asked for: `departure` (a wait-list entry
 * or an offer, with its trip), `date` (a day that was not on the board) or
 * `anytime` (the last-minute list). The contact snapshot a person-less date interest
 * kept is the shop's alone.
 */
export const INTERESTS_CSV = sharedFile<ShopRow<"interestRows">>({
  file: "interests.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "scope", in: "both", value: (row) => row.scope },
    { header: "asked_by", in: "both", value: (row) => row.askedBy },
    { header: "parent_interest_id", in: "shop", value: (row) => row.parentInterestId },
    { header: "trip_id", in: "shop", value: (row) => row.tripId },
    {
      header: "trip_title",
      in: "both",
      value: (row, { tripTitle }) => (row.tripId ? tripTitle.get(row.tripId) : null),
    },
    {
      header: "trip_starts_at",
      in: "both",
      value: (row, { tripStartsAt }) => (row.tripId ? tripStartsAt.get(row.tripId) : null),
    },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    // Resolved at capture time by exact email match against a live diver for a
    // date interest, never back-filled: a null here is an interest nobody could tie to a
    // person, not a lookup this export skipped.
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => nameOf(personName, row.personId),
    },
    { header: "name", in: "shop", value: (row) => row.name },
    { header: "email", in: "shop", value: (row) => row.email },
    { header: "phone", in: "shop", value: (row) => row.phone },
    { header: "course_id", in: "shop", value: (row) => row.courseId },
    // Null for a request that names no course: it says what it is about in
    // `interest`, the column beside this one.
    {
      header: "course_title",
      in: "both",
      value: (row, { courseTitle }) => (row.courseId ? courseTitle.get(row.courseId) : null),
    },
    { header: "interest", in: "both", value: (row) => row.interest },
    { header: "experience_level", in: "both", value: (row) => row.experienceLevel },
    { header: "timing", in: "both", value: (row) => row.timing },
    { header: "preferred_date", in: "shop", value: (row) => row.preferredDate },
    { header: "alternate_date", in: "shop", value: (row) => row.alternateDate },
    { header: "date_flexible", in: "shop", value: (row) => row.dateFlexible },
    { header: "available_from", in: "both", value: (row) => row.availableFrom },
    { header: "available_until", in: "both", value: (row) => row.availableUntil },
    // The seats this interest waits for, themselves included.
    { header: "party_size", in: "both", value: (row) => row.partySize },
    { header: "message", in: "both", value: (row) => row.message },
    { header: "asked_at", in: "both", value: (row) => row.askedAt },
    { header: "created_by_person_id", in: "shop", value: (row) => row.createdByPersonId },
    {
      header: "created_by_name",
      in: "shop",
      value: (row, { personName }) => nameOf(personName, row.createdByPersonId),
    },
    { header: "offered_at", in: "both", value: (row) => row.offeredAt },
    { header: "emailed_at", in: "both", value: (row) => row.emailedAt },
    { header: "promo_id", in: "shop", value: (row) => row.promoId },
    { header: "deal_offered_at", in: "both", value: (row) => row.dealOfferedAt },
    // When the shop closed the interest, and how: `booked` when a seat answered it,
    // `done` when staff marked it, `unsubscribed` when the diver left the list.
    // The shop's bookkeeping, not the diver's, as `handled_as` was on main
    // (minor 4).
    { header: "closed_at", in: "shop", value: (row) => row.closedAt },
    { header: "closed_as", in: "shop", value: (row) => row.closedAs },
    // A private charter and the shop's quote for the boat.
    // The ask is the diver's; the price and who sent it are the shop's.
    { header: "charter", in: "both", value: (row) => row.charter },
    { header: "charter_quote_cents", in: "both", value: (row) => row.charterQuoteCents },
    { header: "charter_quote_currency", in: "both", value: (row) => row.charterQuoteCurrency },
    { header: "charter_quoted_at", in: "both", value: (row) => row.charterQuotedAt },
    {
      header: "charter_quoted_by_person_id",
      in: "shop",
      value: (row) => row.charterQuotedByPersonId,
    },
  ],
  shop: {
    rows: ({ interestRows }) => interestRows,
    note: EXPORT_FILE_NOTES["interests.csv"],
  },
  diver: {
    rows: ({ interestRows }) => interestRows,
    note: "Every time this diver asked the shop for a seat, or the shop offered one: a wait list, a date they asked for, the last-minute list.",
  },
});

export const BOOKING_PAYMENT_EVENTS_CSV = sharedFile<ShopRow<"paymentEventRows">>({
  file: "booking_payment_events.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) => bookingPerson.get(row.bookingId),
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, bookingPerson.get(row.bookingId)),
    },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "previous_status", in: "both", value: (row) => row.previousStatus },
    { header: "amount_cents", in: "both", value: (row) => row.amountCents },
    { header: "manual_held_cents", in: "both", value: (row) => row.manualHeldCents },
    { header: "currency", in: "both", value: (row) => row.currency },
    { header: "provider", in: "both", value: (row) => row.provider },
    { header: "provider_ref", in: "shop", value: (row) => row.providerRef },
    { header: "operation", in: "both", value: (row) => row.operation },
    { header: "source_kind", in: "both", value: (row) => row.sourceKind },
    { header: "checkout_id", in: "both", value: (row) => row.checkoutId },
    { header: "order_id", in: "both", value: (row) => row.orderId },
    { header: "source_held_cents", in: "both", value: (row) => row.sourceHeldCents },
    { header: "method", in: "both", value: (row) => row.method },
    { header: "note", in: "shop", value: (row) => row.note },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "shop",
      value: (row, { personName }) => nameOf(personName, row.recordedByPersonId),
    },
    { header: "occurred_at", in: "both", value: (row) => row.occurredAt },
  ],
  shop: {
    rows: ({ paymentEventRows }) => paymentEventRows,
    note: EXPORT_FILE_NOTES["booking_payment_events.csv"],
  },
  diver: {
    rows: ({ paymentEventRows }) => paymentEventRows,
    note: "Every recorded change to this diver's payment state, oldest first.",
  },
});

// Diver: The checkout attempt itself (booking_checkouts.csv in the shop
// Diver: bundle) is not included: one attempt can cover a whole party
// Diver: sharing a single Stripe session, so its customer_email and totals
// Diver: may not be this diver's — see the module docblock. This is only
// Diver: this diver's own seat within any such attempt.
export const BOOKING_CHECKOUT_BOOKINGS_CSV = sharedFile<ShopRow<"checkoutBookingRows">>({
  file: "booking_checkout_bookings.csv",
  columns: [
    { header: "checkout_id", in: "both", value: (row) => row.checkoutId },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) => bookingPerson.get(row.bookingId) ?? null,
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, bookingPerson.get(row.bookingId)),
    },
    { header: "trip_cents", in: "both", value: (row) => row.tripCents },
    { header: "gear_cents", in: "both", value: (row) => row.gearCents },
    { header: "pass_through_cents", in: "shop", value: (row) => row.passThroughCents },
    { header: "tax_cents", in: "shop", value: (row) => row.taxCents },
    {
      header: "refunded_to_seat_cents",
      in: "shop",
      value: (row) => row.refundedToSeatCents,
    },
  ],
  shop: {
    rows: ({ checkoutBookingRows }) => checkoutBookingRows,
    note: EXPORT_FILE_NOTES["booking_checkout_bookings.csv"],
  },
  diver: {
    rows: ({ checkoutBookingRows }) => checkoutBookingRows,
    note: "Rental gear charged on this diver's own seat within a checkout attempt.",
  },
});

export const BOOKING_ARRIVAL_EVENTS_CSV = sharedFile<ShopRow<"arrivalRows">>({
  file: "booking_arrival_events.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "trip_id", in: "shop", value: (row) => row.tripId },
    { header: "trip_title", in: "both", value: (row, { tripTitle }) => tripTitle.get(row.tripId) },
    {
      header: "trip_starts_at",
      in: "both",
      value: (row, { tripStartsAt }) => tripStartsAt.get(row.tripId),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    {
      header: "person_id",
      in: "shop",
      value: (row, { bookingPerson }) => bookingPerson.get(row.bookingId),
    },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(personName, bookingPerson.get(row.bookingId)),
    },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "source", in: "both", value: (row) => row.source },
    { header: "client_event_id", in: "shop", value: (row) => row.clientEventId },
    { header: "offline_snapshot_saved_at", in: "shop", value: (row) => row.offlineSnapshotSavedAt },
    { header: "recorded_by_person_id", in: "shop", value: (row) => row.recordedByPersonId },
    {
      header: "recorded_by_name",
      in: "both",
      value: (row, { personName }) => personName.get(row.recordedByPersonId),
    },
    { header: "occurred_at", in: "both", value: (row) => row.occurredAt },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ arrivalRows }) => arrivalRows,
    note: EXPORT_FILE_NOTES["booking_arrival_events.csv"],
  },
  diver: {
    rows: ({ arrivalRows }) => arrivalRows,
    note: "When this diver was checked in at the counter, and when that was taken back. Arriving is not boarding — that is roll_call_events.csv.",
  },
});
