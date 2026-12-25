import { z } from "zod";
import { REMINDER_ACTION_CODES } from "@/lib/boarding/readiness-summary";
import { SHOP_CURRENCIES } from "@/lib/money/money";
import {
  emailAddressSchema,
  localeSchema,
  meetingPointSchema,
  tripTitleSchema,
} from "./kind-fields";

export const SHOP_CANCELLATION_PAYMENT_STORIES = [
  "none",
  "refunded",
  "refund_owed",
  "credit_returned",
] as const;
export type ShopCancellationPaymentStory = (typeof SHOP_CANCELLATION_PAYMENT_STORIES)[number];

const tripReminderFields = {
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** The shop's dock call: the 24-hour sentence names the time to be at the dock, not the departure. */
  dockCallMinutes: z.number().int().min(5).max(180).optional(),
  /** A medical answer waits on a doctor's sign-off; the sentence says so in place of the count. */
  medicalReview: z.boolean().optional(),
  readinessUrl: z.url().max(2_000).optional(),
  /** Whether the reminder may end with the reply line (ADR 20260909-reply-keywords); the sender decides. */
  replyKeywords: z.boolean().optional(),
  /** A course session: the sentence says it starts, where a fun dive sails. */
  courseSession: z.boolean().optional(),
  /** Fly-safe wait in hours, never a clock time (H-20261022-reminder-fly-safe-in), on the last night-before reminder. */
  flySafeHours: z.number().int().min(12).max(48).optional(),
};

// One literal per cadence: the delivery row's `kind` dedups a reminder to once per booking.
export const tripReminder7dSchema = z.object({
  kind: z.literal("trip_reminder_7d"),
  ...tripReminderFields,
  /** What the diver still has to finish, not counting the medical review (its own flag). */
  open: z.number().int().min(0).max(40),
  balance: z
    .object({ cents: z.number().int().positive(), currency: z.enum(SHOP_CURRENCIES) })
    .optional(),
});
export const tripReminder24hSchema = z.object({
  kind: z.literal("trip_reminder_24h"),
  ...tripReminderFields,
  diverName: z.string().trim().min(1).max(120).optional(),
  outstanding: z.array(z.enum(REMINDER_ACTION_CODES)).max(40),
  meetingPoint: meetingPointSchema.optional(),
  forecast: z.string().trim().min(1).max(2_000).optional(),
  tripId: z.uuid().optional(),
  personId: z.uuid().optional(),
  flySafeExposureId: z.uuid().optional(),
  flySafeAskCrew: z.boolean().optional(),
});

/**
 * "Your departure moved": one message per booked seat after the eight-second hold (`trip_rescheduled`).
 * The new time, the meeting point only when it moved, and the trip-prep link; `previousStartsAt` equal
 * to `startsAt` means only the place moved. Keyed on the trip's `revision` after the move.
 */
export const tripRescheduledSchema = z.object({
  kind: z.literal("trip_rescheduled"),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  previousStartsAt: z.date(),
  startsAt: z.date(),
  endsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  dockCallMinutes: z.number().int().min(5).max(180).optional(),
  revision: z.number().int().min(0),
  meetingPoint: meetingPointSchema.optional(),
  /** Full rendered-location basis, including the shop-address fallback. */
  meetingPointSnapshot: meetingPointSchema.optional(),
  readinessUrl: z.url().max(2_000).optional(),
  /** Set when the seat moved to another departure (ADR 20261013-staff-move-a-seat); keys the send instead. */
  seatMovedAt: z.date().optional(),
});

export const tripRecapSchema = z.object({
  kind: z.literal("trip_recap"),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** When the diver may fly (`src/lib/safety/fly-safe.ts`); absent, the email says nothing about flying. */
  flySafe: z
    .object({
      from: z.date(),
      hours: z.number().int().min(1).max(72),
      basis: z.enum(["single", "repetitive"]),
      reason: z.enum(["one_dive", "dives_recorded", "dives_planned", "earlier_day"]),
      anchor: z.enum(["last_dive", "scheduled_return"]),
    })
    .optional(),
  recapUrl: z.url().max(2_000),
  unsubscribeUrl: z.url().max(2_000),
  /** Who the greeting names. */
  diverName: z.string().trim().min(1).max(120).optional(),
  /** The day's highlight line the crew saved (`trips.recap_shoutout`), in the shop's words. */
  highlight: z.string().trim().min(1).max(500).optional(),
});

export const tripConditionsHoldSchema = z.object({
  kind: z.literal("trip_conditions_hold"),
  /** The seat, keying a queued retry so erasure, merge and cancel reach it; not tracked per booking. */
  seatId: z.uuid(),
  tripId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  conditionsSummary: z.string().trim().max(600).nullish(),
  tripUrl: z.url().max(2_000),
  publishedAt: z.date(),
});

/** "We're going": the published hold is off and the departure sails. Keyed per seat and per clear. */
export const tripGoingSchema = z.object({
  kind: z.literal("trip_going"),
  seatId: z.uuid(),
  tripId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  tripUrl: z.url().max(2_000),
  clearedAt: z.date(),
});

export const tripBackOnSchema = tripGoingSchema
  .omit({ kind: true, clearedAt: true })
  .extend({ kind: z.literal("trip_back_on"), backOnAt: z.date() });

/**
 * A departure cancelled by the minimum-head-count sweep (src/lib/trips/minimum-seats.ts). Not the
 * blow-out: the diver was told this deadline before paying. Keyed on the trip.
 */
export const tripMinimumNotMetSchema = z.object({
  kind: z.literal("trip_minimum_not_met"),
  tripId: z.uuid(),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** What the departure needed, and what it had when the call was made. */
  minimumBookings: z.number().int().min(1).max(60),
  bookedCount: z.number().int().min(0).max(60),
  /** What happened to this seat's money, same codes as `trip_blowout`. */
  paymentStory: z.enum(SHOP_CANCELLATION_PAYMENT_STORIES),
  /** Back to the shop's own schedule, to find another day. */
  scheduleUrl: z.url().max(2_000),
});

// The weather blow-out cascade message (ADR 20260804-blowout-cascade): tracked per booking;
// `blowoutDiverId` keys idempotency so a resumed cascade never double-sends.
export const tripBlowoutSchema = z.object({
  kind: z.literal("trip_blowout"),
  blowoutDiverId: z.uuid(),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** Weather or `run_ended`; optional so an older queued message still parses and reads as weather. */
  cause: z.enum(["weather", "run_ended"]).optional(),
  /**
   * The money position, never an amount: `refunded` (ADR 20260813-shop-cancellation-refunds-itself),
   * `refund_owed` (captured, could not be reversed here), or `none`.
   */
  paymentStory: z.enum(SHOP_CANCELLATION_PAYMENT_STORIES),
  /** Soonest-first, already admission-filtered for this diver (src/lib/trips/blowout.ts). */
  alternatives: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        startsAt: z.date(),
        bookingUrl: z.url().max(2_000),
      }),
    )
    .max(3),
  /** The shop's public schedule — the graceful landing when no alternative qualifies. */
  scheduleUrl: z.url().max(2_000),
});

/**
 * "Your booking is canceled": one seat, and what happened to the money as a code (plus the reversed
 * amount for `refunded`): `forfeit`, `shop_will_follow_up`, or `none`. Keyed on the booking.
 */
export const bookingCancelledSchema = z.object({
  kind: z.literal("booking_cancelled"),
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  cancelledBy: z.enum(["diver", "shop"]),
  /** When it was canceled; keys the send, so a seat rebooked and canceled again is told again. */
  cancelledAt: z.date(),
  money: z.discriminatedUnion("story", [
    z.object({ story: z.literal("none") }),
    z.object({ story: z.literal("forfeit") }),
    z.object({ story: z.literal("shop_will_follow_up") }),
    z.object({ story: z.literal("credit_returned") }),
    z.object({
      story: z.literal("refunded"),
      amountCents: z.number().int().min(1).max(100_000_000),
      currency: z.string().trim().length(3),
    }),
  ]),
  /** A party lead's cancel: counts of seats that went and stayed. Absent with no party. */
  party: z
    .object({
      cancelled: z.number().int().min(0).max(1_000),
      stayed: z.number().int().min(0).max(1_000),
    })
    .optional(),
  /** Back to the shop's own schedule, to find another day. */
  scheduleUrl: z.url().max(2_000),
});
