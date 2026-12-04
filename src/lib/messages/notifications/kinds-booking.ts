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
  /**
   * The thread's Sign step, carried as the confirmation's first step so one
   * booking is one email (UX review 2026-10-11, item 7): `readinessUrl`'s own
   * `/waiver` page, never a second link (issue #2743). Present only when the
   * trip needs a waiver this diver has not signed; `openJoinSignStep`
   * decides. A diver whose signature still covers the trip gets no waiver line.
   */
  waiverUrl: z.url().max(2_000).optional(),
  packingList: z.array(z.string().trim().min(1).max(100)).max(12).optional(),
  packingLogbook: z.boolean().optional(),
  learningMaterials: learningMaterialsSchema,
  /**
   * The eLearning code the shop handed this student (ADR 20261120-course-elearning-codes). A secret
   * of the shop: it rides this one message to its one student and is never logged.
   */
  elearningCode: z.string().trim().min(1).max(MAX_ELEARNING_CODE_LENGTH).optional(),
  meetingPoint: meetingPointSchema.optional(),
  /**
   * The departure's public `.ics` (`publicTripCalendarPath`): a page anybody
   * may open, so a link to it carries no capability (ux review 2026-10-11,
   * item 5).
   */
  calendarUrl: z.url().max(2_000).optional(),
  money: seatMoneySchema.optional(),
  /**
   * What the card checkout this booking leads settled for the whole party,
   * as Stripe reported it (`settledPartyPayment`, #2447). Display only, and
   * absent unless Stripe's own figure exists.
   */
  partyPaid: z
    .object({
      amountCents: centsSchema,
      currency: z.string().length(3),
      seats: z.number().int().min(1).max(100),
    })
    .optional(),
  /** When free cancellation closes (`cancellationDeadline`); absent when the trip states no window. */
  freeCancellationUntil: z.date().optional(),
  /**
   * Set only by a caller sending a *second* confirmation for the same
   * `bookingId` — a reschedule reactivating a previously-cancelled row, or a
   * staff-triggered resend — so its idempotency key differs from the
   * original. Omitted, the key is stable per booking (the normal one-send
   * case); present, it's this specific send's own timestamp, so a genuine
   * new confirmation can't be swallowed by the provider replaying its cached
   * response to the first one (Codex finding).
   */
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
 * **The copy a co-signing parent gets of the release they just put their name
 * to** (issue #1453, owner decision 2026-09-10).
 *
 * The guardian's address was required and nothing ever read it: a parent
 * signed a liability release for their child, handed over an address, and got
 * nothing, while DiveDay stored a third party's personal data with no reader.
 * This is that reader.
 *
 * Three shapes here are deliberate and a future kind should not copy them
 * without meaning to:
 *
 * - **No `bookingId`.** A guardian is a party to one document, not a customer
 *   and not a per-booking delivery channel, so no `notification_deliveries`
 *   row is written (`sendAndRecordNotification` writes one only for a kind
 *   that carries a booking). That is also why the `notification_kind` pg enum
 *   needs no new value and this ships with no migration.
 * - **No URL of any kind in the payload.** The issue refuses a bearer link to
 *   a third party outright: the release is already signed by the time this
 *   sends, so a second capability URL would be a security surface with nothing
 *   behind it. The renderer takes no `completionUrl` because there is none to
 *   take.
 * - **No address for the minor, and the payload is the whole reason.** The
 *   guardian is the recipient; the minor is the person the message is *about*,
 *   by name, at a named shop, on a named day. A first cut carried `diverEmail`
 *   so `notificationSubjectEmail` could lift it into a column and legal erasure
 *   could sweep a queued copy — the hole issue #1298 closed for
 *   `interest_received`. It only ever half-worked: a twelve-year-old signing on a
 *   shop tablet has no address to lift, and the row stayed unreachable. So this
 *   kind is not queued at all (`notificationIsQueueable`), and with no row to
 *   sweep there is no handle to carry. What is left is a minor's *name*, in a
 *   message that is sent once and retained nowhere.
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
  /**
   * Whether the release is parked in `medical_review` — a physician still owes
   * the shop an answer before this diver may dive.
   *
   * It changes one sentence and it is the reason this field exists. Without it
   * the copy told a parent "there is nothing to do" about the one hold only
   * they can clear: a `dive-domain-expert` pass put a 13-year-old's asthma
   * answer through it and had the family arrive at the dock two days later
   * expecting to dive.
   */
  medicalReviewPending: z.boolean().optional(),
});

/**
 * **A replacement trip-prep link, asked for by the diver whose link died.**
 *
 * Its own kind rather than a reuse, on both available candidates.
 * `booking_confirmation` would tell somebody their seat was just booked days
 * after it was, and `trip_reminder_*` dedups once per booking per cadence
 * (`src/lib/messages/reminders.ts`), so a rescue sent after that cadence had run would
 * be silently swallowed — the one failure this feature cannot have.
 *
 * See `notificationIdempotencyKey` (`./kind-policy.ts`) for how a rescue is keyed in the send
 * queue, and why per-booking is the right granularity (issue #850).
 */
/**
 * The door remembers who opened it (ADR 20260906-before-you-ask, decision 3;
 * H-20260906-diveday-fill-already-knows b): one link to a booking page that arrives with the diver's standing
 * facts folded, sent to an address typed cold into that form when it matches
 * a diver on file. Per booking like the readiness link, so the delivery row
 * is what keeps it to one an hour, and nothing on the page says it went.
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
   * Why the link is going out. Absent is the rescue of an expired link, which
   * every sender before course forms meant; `course_forms` is the waiver send
   * finding the release signed and the course's forms still owed (ADR
   * 20261008-course-forms), so the words say that instead of "expired".
   * `other_day` and `log_entry` are a diver asking, from one booking's page,
   * for the link to another of their days with the shop (H-20261014-other-days-send-fresh, ADR
   * 20261016-fresh-link-per-booking-row): an upcoming day's trip prep, or a
   * past day's recap, whose URL rides in `readinessUrl`.
   */
  purpose: z.enum(["course_forms", "other_day", "log_entry", "cancel_by_text"]).optional(),
});

/**
 * **An offer of a seat on one departure** (ADR 20261017-one-interest-with-a-scope),
 * to a diver who is on the shop's records. Two kinds because the mail class
 * (`offerMailClass`, src/lib/bookings/interests.ts) decides whether the message may carry a
 * way out, and the schema is what makes that structural: an optional
 * `unsubscribeUrl` is one a future caller forgets.
 *
 * **`seat_offer` is service mail**: the diver asked for this (H-20261006-staff-trip-invitation-service's test;
 * Aaron, H-20261005-one-interest-table-names D-2 option b, 2026-10-17): a seat on the departure they joined
 * the wait list for, or the reply to their own date request. It reaches them
 * whatever their courtesy-email setting and carries no unsubscribe (issue
 * #1953).
 *
 * Both keys are `seat-offer/<departure interest>/<offeredAt>`, so a deliberate
 * re-offer is a new send and a double tap is not.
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
  /**
   * The Features switch this offer is the send of, when it is one: the wait
   * list's own offer, or a past-diver suggestion's invite. The retry drain
   * refuses a queued one while that switch is off (ADR
   * 20261005-optional-shop-features). Absent, a staffer reached out to this
   * diver themselves and no switch governs it.
   */
  governedBy: z.enum(["waitlist", "pastDiverInvites"]).optional(),
});

export const seatOfferSchema = seatOfferBase.extend({
  kind: z.literal("seat_offer"),
  /** What the diver asked for: this departure's wait list, or a date. Picks the words. */
  answers: z.enum(["wait_list", "date_request"]),
  /** The waiting party's size (fourth review, item 34). */
  partySize: z.number().int().min(1).max(MAX_PUBLIC_PARTY_SIZE).optional(),
});

/**
 * **Commercial mail** (Aaron, 2026-10-06, issue #1953): the shop deciding to
 * mail someone about a seat it is selling is what 16 CFR 316.2 describes, so it
 * carries the one-click courtesy unsubscribe, and through it the postal footer
 * (`withPostalFooter`, render.ts), and is not sent to a person whose
 * `courtesyEmailOptOutAt` is set.
 */
export const seatOfferCommercialSchema = seatOfferBase.extend({
  kind: z.literal("seat_offer_commercial"),
  /** Who asked: the words say "a seat opened" to a waiting diver and "the shop is offering" to the rest. */
  askedBy: z.enum(["diver", "shop"]),
  unsubscribeUrl: z.url().max(2_000),
  /** The waiting party's size (fourth review, item 34). */
  partySize: z.number().int().min(1).max(MAX_PUBLIC_PARTY_SIZE).optional(),
  /** The run's date that filled, for an offer the nightly roll sent (item 31). */
  sailedStartsAt: z.date().optional(),
  /**
   * On a course session, the course's own prerequisite note in the shop's
   * words, so an offer to Rescue or Divemaster never implies the diver already
   * qualifies (dive-domain review N3).
   */
  prerequisiteNote: z.string().trim().min(1).max(2_000).optional(),
  /**
   * **The deal this offer carries** (ADR 20260727-last-minute-fill-promos; the
   * deal is an offer with a discount, ADR 20261017-one-interest-with-a-scope). Set
   * together: the code the diver types at booking, one of a percent or a fixed
   * amount (in minor units, with `currency`), and when the code stops working
   * (pinned to the departure). Absent, this is an ordinary offer.
   */
  code: z.string().trim().min(1).max(40).optional(),
  discountPercent: z.number().int().min(1).max(100).optional(),
  discountAmountCents: z.number().int().positive().optional(),
  currency: z.string().trim().length(3).optional(),
  expiresAt: z.date().optional(),
});

// A pay-at-booking checkout the diver never finished (docs ADR
// 20260726-abandoned-checkout-recovery). No bookingId: a party checkout
// covers several bookings with no reliable "lead" booking to key on
// (booking_checkout_bookings carries no ordering/lead marker), so this is
// scoped to the checkout itself and, like welcome/staff_invite above,
// structurally excluded from TrackedNotification — dedup lives on
// booking_checkouts.abandonedRecoverySentAt instead of a per-booking row.
//
// `unsubscribeUrl` is required, in the same shape as the two siblings above:
// this send goes to someone with no confirmed booking behind it, which is what
// makes it commercial rather than service messaging
// (ADR 20260814-checkout-recovery-is-commercial, H-20260724-channel-sends-booking-waiver). Required rather than
// optional on purpose — an optional field is one a future caller forgets.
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
