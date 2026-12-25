import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { TURN_AWAY_REASONS } from "@/lib/boarding/turn-away";
import { PARTICIPANT_TYPES } from "@/lib/bookings/participant-types";
import { DIVE_RECENCY_BANDS } from "@/lib/certifications/dive-recency";
import { WELCOME_HELLOS } from "@/lib/day/welcome-cue";
import { CANCELLED_BY, OWED_AFTER_CANCEL_REASONS } from "@/lib/money/owed-after-cancel";
import { RE_ENTRY_ASKS } from "@/lib/training/re-entry";
import { DIVE_INTENTS } from "@/lib/trips/dive-intent";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { emailCheck } from "./email-check";
import { jsonOf, textList } from "./json";
import { tripsWithDeleted } from "./trips";

/**
 * **What the shop decided about the seat**, and nothing else. Arrival and roll call are
 * trails read beside it, never mirrored here (ADR 20261104-arrival-is-a-trail).
 */
export const bookingStatus = pgEnum("booking_status", ["booked", "cancelled", "no_show"]);
export type BookingStatus = (typeof bookingStatus.enumValues)[number];

/**
 * **Why the desk turned a diver away** (H-20261015-who-may-turn-someone): a category, never the
 * evidence behind it.
 */
export const turnAwayReason = pgEnum("turn_away_reason", TURN_AWAY_REASONS);

/** Why a cancelled seat still holds money a person must settle; `src/lib/money/owed-after-cancel.ts`. */
export const owedAfterCancelReason = pgEnum("owed_after_cancel_reason", OWED_AFTER_CANCEL_REASONS);

/** Who cancelled a seat that still holds money; `src/lib/money/owed-after-cancel.ts`. */
export const cancelledBy = pgEnum("cancelled_by", CANCELLED_BY);

/**
 * **Diver, snorkeler or rider** (ADR 20261007-participant-types): all three are a counted seat
 * and a waiver; only a diver is asked for a card, buddied, or packed tanks for.
 */
export const participantType = pgEnum("participant_type", PARTICIPANT_TYPES);

/**
 * **How recently this diver has been in the water**, in their own coarse bands, never a date
 * (ADR 20260821-currency-is-what-catches-people). A self-report, not a card: it does not
 * expire and nothing verifies it.
 */
export const diveRecencyBand = pgEnum("dive_recency_band", DIVE_RECENCY_BANDS);

/**
 * **What this dive is for, in the diver's own words** (ADR 20260904-reef-all-the-way-down). The
 * crew reads a count; it gates, ranks and pairs nothing.
 */
export const diveIntent = pgEnum("dive_intent", DIVE_INTENTS);

/**
 * **What a first-timer chose to tell the crew**, asked on `/ready` beside the `welcome_shared_at`
 * consent. Fixed choices, never free text, so no medical detail reaches a roster. Gates nothing.
 */
export const welcomeHello = pgEnum("welcome_hello", WELCOME_HELLOS);

/**
 * **The one support a diver easing back asked for** (ADR 20260904-reef-all-the-way-down). None
 * of these gates a booking.
 */
export const reEntryAsk = pgEnum("re_entry_ask", RE_ENTRY_ASKS);

export const bookings = pgTable(
  "bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    // The trip's key is `bookings_trip_shop_fk` below, over the shop too.
    tripId: uuid("trip_id").notNull(),
    personId: uuid("person_id").notNull(),
    offlineAssignmentGeneration: integer("offline_assignment_generation").notNull().default(0),
    /**
     * Enriched air, billed per dive; written only for a verified nitrox card, and prep re-checks the
     * card so a later revocation downgrades the seat to air.
     */
    wantsNitrox: boolean("wants_nitrox").notNull().default(false),
    /**
     * The rental kinds paid for at checkout. It matters for a held seat (`identity_unconfirmed_at`),
     * which writes nothing to the matched person's fit. Never nitrox.
     */
    paidRentalKinds: jsonOf("paid_rental_kinds", textList).notNull().default([]),
    /**
     * Every type holds a seat against `trips.capacity`; only a diver also counts against
     * `trips.diver_capacity` (ADR 20261007-participant-types).
     */
    participantType: participantType("participant_type").notNull().default("diver"),
    /**
     * **What this seat was sold as**, written once and never changed (ADR 20261007-participant-types).
     * A seat booked to dive and now snorkeling shows "booked as diver" to the crew, because a type
     * change at the desk is the one door that clears a cert block without a card. No default.
     */
    bookedAs: participantType("booked_as").notNull(),
    conditionsBriefedAt: timestamp("conditions_briefed_at", { withTimezone: true }),
    /**
     * **The diver answered "Anything changed?" for this seat** (ADR 20260904-reef-all-the-way-down).
     * Per booking, because the question is asked once per departure.
     */
    carriedFactsConfirmedAt: timestamp("carried_facts_confirmed_at", { withTimezone: true }),
    /**
     * The diver's answer to "when did you last dive?" (ADR 20260821-currency-is-what-catches-people).
     * Null is "not said", never a default that reads as a claim.
     */
    lastDivedBand: diveRecencyBand("last_dived_band"),
    /**
     * The diver's answer to "what's this dive for?" (ADR 20260904-reef-all-the-way-down), on the
     * booking because it is a fact with a date on it. Null is "not said". Gates nothing.
     */
    diveIntent: diveIntent("dive_intent"),
    /**
     * The support a diver easing back asked for (ADR 20260904-reef-all-the-way-down); null is
     * nothing. Gates nothing.
     */
    reEntryAsk: reEntryAsk("re_entry_ask"),
    hotelPickupLocation: text("hotel_pickup_location"),
    /**
     * Meal preference for the galley, asked only with lunch aboard. Not an allergy record: the
     * question's hint sends a food allergy to the shop.
     */
    dietaryNote: text("dietary_note"),
    /** Staff-set, e.g. "07:15". */
    pickupTime: text("pickup_time"),
    status: bookingStatus("status").notNull().default("booked"),
    /**
     * **Where this seat's current life starts on the arrival trail**: the highest
     * `booking_arrival_events.seq` it held when rebooked, restored or moved; `seatCheckedIn` reads
     * only rows after it. A sequence, not a time, so a frozen clock cannot misplace a check-in.
     */
    arrivalTrailAfterSeq: bigint("arrival_trail_after_seq", { mode: "number" }),
    /**
     * **When this seat last began a new life**, for the offline counter: a tap queued on a copy
     * saved before it is refused (`offlineTapAboutAnotherSeatOrDay`). Null on a seat never reopened.
     */
    seatReopenedAt: timestamp("seat_reopened_at", { withTimezone: true }),
    rebookedAt: timestamp("rebooked_at", { withTimezone: true }),
    /**
     * **The desk saw this diver and turned them away**, and why (`turnBookingAway`); set with
     * `status = 'no_show'`. A category only, never a medical answer. Erasure clears it and keeps
     * `turned_away_at`.
     */
    turnedAwayReason: turnAwayReason("turned_away_reason"),
    /**
     * **When the desk turned this diver away**, kept apart from the reason so erasure can clear the
     * reason and the record never reads "did not arrive".
     */
    turnedAwayAt: timestamp("turned_away_at", { withTimezone: true }),
    /**
     * **The diver said they are running late**; check-in clears it. Gates nothing.
     */
    runningLateAt: timestamp("running_late_at", { withTimezone: true }),
    /**
     * Money held after a cancel that needs a person (`owed-cancellation-refunds.ts`): when, why
     * (owed back, or a refund-or-keep decision) and who cancelled. Set and cleared together.
     */
    cancellationRefundOwedAt: timestamp("cancellation_refund_owed_at", { withTimezone: true }),
    cancellationRefundOwedReason: owedAfterCancelReason("cancellation_refund_owed_reason"),
    cancellationRefundOwedBy: cancelledBy("cancellation_refund_owed_by"),
    /**
     * The in-flight checkout attempt (`payment_operation_intents.id`); a second attempt claims the
     * seat only while this is null, so two cannot both mint a Stripe session. Not a typed FK:
     * the reference is mutual and Drizzle cannot type it.
     */
    pendingCheckoutIntentId: uuid("pending_checkout_intent_id"),
    /**
     * Set when the counter seated a diver whose typed name disagrees with the record picked: the
     * seat may be a different human (H-20260724-one-person-per-email). While set, readiness fails
     * closed (`identity_unconfirmed`) so nobody boards on borrowed evidence.
     */
    identityUnconfirmedAt: timestamp("identity_unconfirmed_at", { withTimezone: true }),
    /**
     * **The recap link's epoch**: every recap link signs it, and an email or phone change bumps it
     * so a link mailed to the old address opens nothing.
     */
    recapLinkEpoch: integer("recap_link_epoch").notNull().default(0),
    /**
     * The name this booking was made under when it differs from the matched person's; set and
     * cleared with `identity_unconfirmed_at`, and names the split-off record.
     */
    identityBookedAs: text("identity_booked_as"),
    /**
     * **Where this seat's mail goes when its diver holds no address of their own**: a second diver
     * on a shared inbox (`people_shop_email_unique`). Never a login or a lookup key.
     */
    deliveryEmail: text("delivery_email"),
    /**
     * **An emergency contact for the person on a held seat**: the matched record's contact is
     * somebody else's next of kin, so it is withheld while held and this is read instead. A pair or
     * nothing (`bookings_held_emergency_contact_pair`).
     */
    heldEmergencyContactName: text("held_emergency_contact_name"),
    heldEmergencyContactPhone: text("held_emergency_contact_phone"),
    /**
     * **A reschedule notice this seat was skipped for** while held: the earliest start it last knew
     * and whether the place moved. Confirming sends one catch-up notice and clears both.
     */
    rescheduleMissedFrom: timestamp("reschedule_missed_from", { withTimezone: true }),
    rescheduleMissedPlace: boolean("reschedule_missed_place").notNull().default(false),
    /**
     * **The fly-safe wait the night-before email told this seat, in hours**
     * (H-20261022-reminder-fly-safe-in). A later itinerary change may correct it.
     */
    flySafeHoursTold: integer("fly_safe_hours_told"),
    /** Encrypted possible-exposure ledger bound to its shop and seat; absent for older reminders. */
    flySafeRecipientSealed: text("fly_safe_recipient_sealed"),
    /** An exposure whose original recipient or sealed ledger cannot be recovered. */
    flySafeRecipientUnknown: boolean("fly_safe_recipient_unknown").notNull().default(false),
    /** The specific outstanding guidance state staff explicitly resolved. */
    flySafeAcknowledgementFingerprint: text("fly_safe_acknowledgement_fingerprint"),
    flySafeAcknowledgedAt: timestamp("fly_safe_acknowledged_at", { withTimezone: true }),
    flySafeAcknowledgedByPersonId: uuid("fly_safe_acknowledged_by_person_id").references(
      () => peopleWithRemoved.id,
      { onDelete: "set null" },
    ),
    /** A correction was accepted by the provider or persisted for retry. */
    flySafeCorrectedAt: timestamp("fly_safe_corrected_at", { withTimezone: true }),
    /** Generation fenced against an older queued retry failing. */
    flySafeCorrectionId: uuid("fly_safe_correction_id"),
    /** Bounds unattended correction claims for the current recommendation. */
    flySafeCorrectionAttempts: integer("fly_safe_correction_attempts").notNull().default(0),
    /** A recoverable, expiring send claim. Its token fences stale workers. */
    flySafeCorrectionLeaseId: uuid("fly_safe_correction_lease_id"),
    flySafeCorrectionLeaseUntil: timestamp("fly_safe_correction_lease_until", {
      withTimezone: true,
    }),
    /**
     * **The booker said this diver is under 18**. A date of birth on file decides; with none, the
     * release asks a guardian to co-sign. On the seat, never the person, and gates nothing at the sale.
     */
    minorDeclaredAt: timestamp("minor_declared_at", { withTimezone: true }),
    /**
     * **The age typed beside "Under 18"**, in whole years; gates nothing, and a date of birth
     * outranks it.
     */
    declaredAge: smallint("declared_age"),
    /**
     * Every party seat but the organizer's points at the organizer's booking
     * (ADR 20260804-seat-claim-links); cleared when a cancelled row is reused by a new booking, so a
     * stale party cannot leak a claim link. Not a typed FK: Drizzle cannot type a self-reference.
     */
    partyLeadBookingId: uuid("party_lead_booking_id"),
    /** Explicit party reservation deadline; settled seats clear it under their payment lock. */
    groupHoldUntil: timestamp("group_hold_until", { withTimezone: true }),
    groupHoldExpiredAt: timestamp("group_hold_expired_at", { withTimezone: true }),
    /**
     * When a party member claimed this seat through `/claim/[token]`. Null still boards: claiming
     * is an upgrade, never a requirement.
     */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /**
     * **The party lead typed the contact of a seat declared Under 18**: until claimed, that address
     * cannot prove a guardian, so nothing sent there carries a readiness or release link.
     */
    contactTypedByLeadAt: timestamp("contact_typed_by_lead_at", { withTimezone: true }),
    /**
     * The partner slug whose link sent this diver (`partnerReferralSlug`); null is the ordinary
     * case and nothing depends on it.
     */
    referralSource: text("referral_source"),
    /**
     * **The diver said the crew may know this is a first trip, or a long return**: the consent alone;
     * the cue is derived at read. Written only by the diver on `/ready`. On the booking because it is
     * permission for one departure's crew, never standing.
     */
    welcomeSharedAt: timestamp("welcome_shared_at", { withTimezone: true }),
    /**
     * Only ever non-null while `welcome_shared_at` is; cleared with it.
     */
    welcomeHello: welcomeHello("welcome_hello"),
    /**
     * **What the instructor told this student to do next**, verbatim; refused on a departure with no
     * course. The three columns move together.
     */
    courseNextStep: text("course_next_step"),
    courseNextStepAt: timestamp("course_next_step_at", { withTimezone: true }),
    courseNextStepByPersonId: uuid("course_next_step_by_person_id"),
    /** Staff-owned preparation follow-up only; never a readiness or certification fact. */
    courseFollowupByPersonId: uuid("course_followup_by_person_id"),
    courseFollowupAt: timestamp("course_followup_at", { withTimezone: true }),
    courseFollowupRevision: integer("course_followup_revision").notNull().default(0),
    courseMaterialsDoneAt: timestamp("course_materials_done_at", { withTimezone: true }),
    courseMaterialsDoneByPersonId: uuid("course_materials_done_by_person_id"),
    /**
     * **A referral student** (glossary "Referral student"): open-water dives here after another
     * instructor's theory. Two papers, each stamped with who and when. Bookkeeping, never a gate.
     */
    referredInAt: timestamp("referred_in_at", { withTimezone: true }),
    referredInByPersonId: uuid("referred_in_by_person_id"),
    referralFormAt: timestamp("referral_form_at", { withTimezone: true }),
    referralFormByPersonId: uuid("referral_form_by_person_id"),
    referralRecordAt: timestamp("referral_record_at", { withTimezone: true }),
    referralRecordByPersonId: uuid("referral_record_by_person_id"),
    /**
     * **A training mark** (ADR 20261012-course-forms-on-charters-and-counter): staff said this seat
     * carries a training dive for the named enrollment. Only a staff act; re-checked at every read
     * (`trainingMarkValidity`) so a stale mark never relaxes boarding. The FK takes the default
     * action, so a hard delete of a marked enrollment fails.
     */
    trainingEnrollmentBookingId: uuid("training_enrollment_booking_id"),
    trainingMarkedAt: timestamp("training_marked_at", { withTimezone: true }),
    trainingMarkedByPersonId: uuid("training_marked_by_person_id"),
    /** Planned instructor for this marked student; not proof of an underwater group. */
    trainingPlanInstructorPersonId: uuid("training_plan_instructor_person_id"),
    trainingPlanByPersonId: uuid("training_plan_by_person_id"),
    trainingPlanAt: timestamp("training_plan_at", { withTimezone: true }),
    /**
     * **Who cleared a training mark that relaxed a boarding block, when, and why**. The three
     * columns move together.
     */
    trainingClearedAt: timestamp("training_cleared_at", { withTimezone: true }),
    trainingClearedByPersonId: uuid("training_cleared_by_person_id"),
    trainingClearedReason: text("training_cleared_reason", {
      enum: ["forms_owed", "mark_invalid"],
    }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // A seat is on its own shop's trip, so a join by `trip_id` alone stays in one shop.
    foreignKey({
      name: "bookings_trip_shop_fk",
      columns: [table.shopId, table.tripId],
      foreignColumns: [tripsWithDeleted.shopId, tripsWithDeleted.id],
    }),
    // The marked course seat is this shop's, enforced over (shop_id, id).
    foreignKey({
      name: "bookings_training_enrollment_fk",
      columns: [table.shopId, table.trainingEnrollmentBookingId],
      foreignColumns: [table.shopId, table.id],
    }),
    uniqueIndex("bookings_shop_id_id_unique").on(table.shopId, table.id),
    uniqueIndex("bookings_shop_trip_id_unique").on(table.shopId, table.tripId, table.id),
    sameShopKey(table.shopId, table.partyLeadBookingId, table),
    emailCheck("bookings_delivery_email_canonical", table.deliveryEmail),
    check("bookings_party_lead_not_self", sql`${table.partyLeadBookingId} <> ${table.id}`),
    index("bookings_training_plan_instructor_idx").on(table.trainingPlanInstructorPersonId),
    index("bookings_training_plan_by_idx").on(table.trainingPlanByPersonId),
    index("bookings_training_enrollment_idx")
      .on(table.trainingEnrollmentBookingId)
      .where(sql`${table.trainingEnrollmentBookingId} is not null`),
    // A mark nobody is recorded as having made is not one boarding may read.
    check(
      "bookings_training_mark_attributed",
      sql`(${table.trainingEnrollmentBookingId} is null) = (${table.trainingMarkedAt} is null)
        and (${table.trainingMarkedAt} is null) = (${table.trainingMarkedByPersonId} is null)`,
    ),
    check(
      "bookings_training_cleared_attributed",
      sql`(${table.trainingClearedAt} is null) = (${table.trainingClearedByPersonId} is null)
        and (${table.trainingClearedAt} is null) = (${table.trainingClearedReason} is null)
        and (${table.trainingClearedReason} is null or ${table.trainingClearedReason} in ('forms_owed', 'mark_invalid'))`,
    ),
    check(
      "bookings_training_mark_not_self",
      sql`${table.trainingEnrollmentBookingId} is null or ${table.trainingEnrollmentBookingId} <> ${table.id}`,
    ),
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("bookings_person_id_idx").on(table.personId),
    index("bookings_course_followup_person_idx").on(table.courseFollowupByPersonId, table.shopId),
    uniqueIndex("bookings_trip_person_unique").on(table.tripId, table.personId),
    // Enriched air only for a diver.
    check(
      "bookings_nitrox_is_a_divers",
      sql`not ${table.wantsNitrox} or ${table.participantType} = 'diver'`,
    ),
    check(
      "bookings_course_next_step_attributed",
      sql`(${table.courseNextStep} is null) = (${table.courseNextStepAt} is null)
        and (${table.courseNextStepAt} is null) = (${table.courseNextStepByPersonId} is null)`,
    ),
    check(
      "bookings_course_next_step_bounded",
      sql`${table.courseNextStep} is null
        or (length(btrim(${table.courseNextStep})) > 0 and length(${table.courseNextStep}) <= 280)`,
    ),
    // Both or neither (`readEmergencyContact`'s rule).
    check(
      "bookings_held_emergency_contact_pair",
      sql`(${table.heldEmergencyContactName} is null) = (${table.heldEmergencyContactPhone} is null)`,
    ),
    // A tick nobody is recorded as having made is not one the roster may show.
    check(
      "bookings_course_materials_done_attributed",
      sql`(${table.courseMaterialsDoneAt} is null) = (${table.courseMaterialsDoneByPersonId} is null)`,
    ),
    check(
      "bookings_course_followup_attributed",
      sql`(${table.courseFollowupAt} is null) = (${table.courseFollowupByPersonId} is null)`,
    ),
    check("bookings_course_followup_revision", sql`${table.courseFollowupRevision} >= 0`),
    check(
      "bookings_referral_attributed",
      sql`(${table.referredInAt} is null) = (${table.referredInByPersonId} is null)
        and (${table.referralFormAt} is null) = (${table.referralFormByPersonId} is null)
        and (${table.referralRecordAt} is null) = (${table.referralRecordByPersonId} is null)
        and (${table.referredInAt} is not null or (${table.referralFormAt} is null and ${table.referralRecordAt} is null))`,
    ),
    // Only a released seat (or one given up since) can carry a turn-away.
    check(
      "bookings_declared_age_range",
      sql`${table.declaredAge} is null or (${table.declaredAge} between 0 and 17 and ${table.minorDeclaredAt} is not null)`,
    ),
    check(
      "bookings_turned_away_is_released",
      sql`${table.turnedAwayAt} is null or ${table.status} in ('no_show', 'cancelled')`,
    ),
    // Erasure clears the category and keeps the fact.
    check(
      "bookings_owed_after_cancel_is_whole",
      sql`(${table.cancellationRefundOwedAt} is null) = (${table.cancellationRefundOwedReason} is null) and (${table.cancellationRefundOwedAt} is null) = (${table.cancellationRefundOwedBy} is null)`,
    ),
    check(
      "bookings_turned_away_reason_has_time",
      sql`${table.turnedAwayReason} is null or ${table.turnedAwayAt} is not null`,
    ),
    index("bookings_trip_idx").on(table.tripId),
    index("bookings_shop_person_idx").on(table.shopId, table.personId),
    index("bookings_party_lead_idx").on(table.partyLeadBookingId),
    index("bookings_group_hold_due_idx")
      .on(table.groupHoldUntil)
      .where(sql`${table.groupHoldUntil} is not null`),
    /** Backs the referred-seat count on Reports. */
    index("bookings_shop_referral_idx").on(table.shopId, table.referralSource),
    sameShopKey(table.shopId, table.flySafeAcknowledgedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.courseNextStepByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.courseFollowupByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.courseMaterialsDoneByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.referredInByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.referralFormByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.referralRecordByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.trainingMarkedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.trainingPlanInstructorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.trainingPlanByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.trainingClearedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

/**
 * What a `booking_capabilities` row authorizes: `readiness` is the diver's self-service page,
 * `confirm` the post-booking confirmation, `claim` one party seat (ADR 20260804-seat-claim-links),
 * revoked for every sibling once one is used.
 */
export const bookingCapabilityPurpose = pgEnum("booking_capability_purpose", [
  "group_claim",
  "readiness",
  "confirm",
  "claim",
  // Ten minutes, consumed by the booking it leads to (ADR 20260906-before-you-ask).
  "handoff",
  // Opens only `/ready/<token>/forms` (ADR 20261008-course-forms).
  "course_forms",
  // A one-use, browser-only receipt for an opted-in device-memory write; never a link.
  "returning_diver_receipt",
]);

/**
 * A revocable, expiring bearer credential over one booking. Its link is derived from the row,
 * never stored (ADR 20261104-derived-booking-link-tokens). At most one live link per booking,
 * purpose and `delivered`; a trigger refuses any change to the row's identity, because the token
 * binds only the id and purpose.
 */
export const bookingCapabilities = pgTable(
  "booking_capabilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").notNull(),
    purpose: bookingCapabilityPurpose("purpose").notNull(),
    /** Strict database order for receipt issuance, independent of app/device clocks. */
    returningOrder: bigserial("returning_order", { mode: "bigint" }).notNull(),
    /** HMAC of the opt-in, shop-scoped device slot; null for other capabilities. */
    returningDeviceHash: text("returning_device_hash"),
    /** Per-shop clear generation captured when the diver opted in. */
    returningDeviceGeneration: text("returning_device_generation"),
    /**
     * Which key signs this row's link: 1 is from `AUTH_SECRET`, 2 and up from `BOOKING_LINK_SECRET`.
     * Null only on a `returning_diver_receipt`.
     */
    keyVersion: smallint("key_version"),
    issuedAt: appNowTimestamp("issued_at").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * The token left only inside a message to the contact on file. A browser-handed link proves
     * only a typed name, so other bookings wait for a delivered one.
     */
    delivered: boolean("delivered").notNull().default(false),
    /** The undelivered redirect readiness capability this one-use receipt is bound to. */
    sourceCapabilityId: uuid("source_capability_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("booking_capabilities_booking_purpose_idx").on(
      table.bookingId,
      table.purpose,
      table.revokedAt,
    ),
    // One live link per booking, purpose and audience; `delivered` stays in the key so the browser's
    // link never gains the emailed one's reach. Issuing races resolve ON CONFLICT on this predicate.
    uniqueIndex("booking_capabilities_live_link_idx")
      .on(table.bookingId, table.purpose, table.delivered)
      .where(sql`${table.revokedAt} is null and ${table.sourceCapabilityId} is null`),
    index("booking_capabilities_returning_device_idx")
      .on(table.returningDeviceHash, table.purpose, table.returningOrder)
      .where(sql`${table.returningDeviceHash} is not null`),
    uniqueIndex("booking_capabilities_returning_receipt_source_unique")
      .on(table.sourceCapabilityId)
      .where(sql`${table.sourceCapabilityId} is not null`),
    check(
      "booking_capabilities_returning_diver_source",
      // Postgres refuses a new enum value used in the transaction that adds it.
      sql`(${table.purpose}::text = 'returning_diver_receipt') = (${table.sourceCapabilityId} is not null)`,
    ),
    check(
      "booking_capabilities_key_version_iff_link",
      sql`(${table.sourceCapabilityId} is null) = (${table.keyVersion} is not null)`,
    ),
    check("booking_capabilities_key_version_range", sql`${table.keyVersion} between 1 and 9`),
    sameShopKey(table.shopId, table.bookingId, bookings),
  ],
);

export type Booking = typeof bookings.$inferSelect;
