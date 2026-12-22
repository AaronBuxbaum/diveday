import { z } from "zod";
import { MAX_ELEARNING_CODE_LENGTH } from "@/lib/training/course-codes";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import {
  centsSchema,
  emailAddressSchema,
  learningMaterialsSchema,
  localeSchema,
  meetingPointSchema,
  seatMoneySchema,
  tripTitleSchema,
} from "./kind-fields";

export const bookingConfirmationSchema = z.object({
  kind: z.literal("booking_confirmation"),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  dockCallMinutes: z.number().int().min(5).max(180).optional(),
  /** A course session: it starts rather than sails, so the words name no boat or dock. */
  courseSession: z.boolean().optional(),
  readinessUrl: z.url().max(2_000).optional(),
  /** The Sign step as the confirmation's first step: `readinessUrl`'s `/waiver` page, only when unsigned (`openJoinSignStep`). */
  waiverUrl: z.url().max(2_000).optional(),
  packingList: z.array(z.string().trim().min(1).max(100)).max(12).optional(),
  packingLogbook: z.boolean().optional(),
  learningMaterials: learningMaterialsSchema,
  /** The shop's eLearning code (ADR 20261120-course-elearning-codes): a shop secret, never logged. */
  elearningCode: z.string().trim().min(1).max(MAX_ELEARNING_CODE_LENGTH).optional(),
  meetingPoint: meetingPointSchema.optional(),
  /** The departure's public `.ics`; carries no capability. */
  calendarUrl: z.url().max(2_000).optional(),
  money: seatMoneySchema.optional(),
  /** Stripe's settled party total (`settledPartyPayment`), display only. */
  partyPaid: z
    .object({
      amountCents: centsSchema,
      currency: z.string().length(3),
      seats: z.number().int().min(1).max(100),
    })
    .optional(),
  /** When free cancellation closes (`cancellationDeadline`); absent when the trip states no window. */
  freeCancellationUntil: z.date().optional(),
  /** Only on a second confirmation for the same booking, so its idempotency key differs from the first. */
  confirmedAt: z.date().optional(),
});

export const waiverRequestSchema = z.object({
  kind: z.literal("waiver_request"),
  waiverRecordId: z.uuid(),
  /** Present for trip-issued links; omitted for an independent person waiver. */
  bookingId: z.uuid().optional(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  /** Present when the link was requested from a departure; omitted otherwise. */
  tripTitle: tripTitleSchema.optional(),
  completionUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

/**
 * The copy a co-signing parent gets of the release they signed. No `bookingId` (no delivery row),
 * no URL (no bearer link to a third party), and not queued, so the minor's name is retained nowhere.
 */
export const guardianReleaseCopySchema = z.object({
  kind: z.literal("guardian_release_copy"),
  waiverRecordId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  guardianName: z.string().trim().min(1).max(120),
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  releaseTitle: z.string().trim().min(1).max(200),
  releaseVersion: z.number().int(),
  signedAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** Parked in `medical_review`: the copy must not tell a parent there is nothing to do. */
  medicalReviewPending: z.boolean().optional(),
});

export const signedReleaseCopySchema = z.object({
  kind: z.literal("signed_release_copy"),
  waiverRecordId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  releaseTitle: z.string().trim().min(1).max(200),
  releaseVersion: z.number().int(),
  releaseBody: z.string().min(1),
  signedAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  medicalReviewPending: z.boolean(),
  doctorFormUrl: z.url().max(2_000).optional(),
});

/**
 * The door remembers who opened it (ADR 20260906-before-you-ask; H-20260906-diveday-fill-already-knows):
 * a booking-page link with standing facts folded, to a typed address matching a diver on file; one an hour per booking.
 */
export const bookingHandoffSchema = z.object({
  kind: z.literal("booking_handoff"),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  bookingUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

export const readinessLinkSchema = z.object({
  kind: z.literal("readiness_link"),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  readinessUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** A course session: the rescue words say first day, not sailing. */
  courseSession: z.boolean().optional(),
  /**
   * Why the link goes out: absent is an expired-link rescue; `course_forms` (ADR 20261008-course-forms);
   * `other_day`/`log_entry` link another of the diver's days (H-20261014-other-days-send-fresh).
   */
  purpose: z.enum(["course_forms", "other_day", "log_entry", "cancel_by_text"]).optional(),
});

/**
 * A seat offer (ADR 20261017-one-interest-with-a-scope). Two kinds so the mail class (`offerMailClass`)
 * is structural. `seat_offer` is service mail the diver asked for (H-20261006-staff-trip-invitation-service):
 * no unsubscribe. Keyed `seat-offer/<interest>/<offeredAt>`.
 */
const seatOfferBase = z.object({
  /** The departure interest the offer is for. */
  interestId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  /** A course session: it starts rather than sails, so the words name no boat. */
  courseSession: z.boolean().optional(),
  startsAt: z.date(),
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  bookingUrl: z.url().max(2_000),
  /** The offer timestamp, so each deliberate re-offer is a distinct send. */
  offeredAt: z.date(),
  /** The Features switch governing this offer; the retry drain refuses it while off (ADR 20261005-optional-shop-features). */
  governedBy: z.enum(["waitlist", "pastDiverInvites"]).optional(),
});

export const seatOfferSchema = seatOfferBase.extend({
  kind: z.literal("seat_offer"),
  /** What the diver asked for: this departure's wait list, or a date. Picks the words. */
  answers: z.enum(["wait_list", "date_request"]),
  /** The waiting party's size. */
  partySize: z.number().int().min(1).max(MAX_PUBLIC_PARTY_SIZE).optional(),
});

/** Commercial mail (16 CFR 316.2): courtesy unsubscribe, postal footer, and never to an opted-out person. */
export const seatOfferCommercialSchema = seatOfferBase.extend({
  kind: z.literal("seat_offer_commercial"),
  /** Who asked: the words say "a seat opened" to a waiting diver and "the shop is offering" to the rest. */
  askedBy: z.enum(["diver", "shop"]),
  unsubscribeUrl: z.url().max(2_000),
  /** The waiting party's size. */
  partySize: z.number().int().min(1).max(MAX_PUBLIC_PARTY_SIZE).optional(),
  /** The run's date that filled, for an offer the nightly roll sent. */
  sailedStartsAt: z.date().optional(),
  /** On a course, its prerequisite note, so an offer never implies the diver qualifies. */
  prerequisiteNote: z.string().trim().min(1).max(2_000).optional(),
  /** The deal (ADR 20260727-last-minute-fill-promos): code, percent or fixed amount, and expiry, set together. */
  code: z.string().trim().min(1).max(40).optional(),
  discountPercent: z.number().int().min(1).max(100).optional(),
  discountAmountCents: z.number().int().positive().optional(),
  currency: z.string().trim().length(3).optional(),
  expiresAt: z.date().optional(),
});

// An unfinished pay-at-booking checkout (ADR 20260726-abandoned-checkout-recovery), keyed on the checkout,
// deduped by `abandonedRecoverySentAt`. Commercial, so `unsubscribeUrl` is required
// (ADR 20260814-checkout-recovery-is-commercial).
export const checkoutRecoverySchema = z.object({
  kind: z.literal("checkout_recovery"),
  checkoutId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  checkoutUrl: z.url().max(2_000),
  unsubscribeUrl: z.url().max(2_000),
});
