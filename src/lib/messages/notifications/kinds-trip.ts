import { z } from "zod";
import {
  emailAddressSchema,
  localeSchema,
  meetingPointSchema,
  tripTitleSchema,
} from "./kind-fields";

/**
 * **A reminder is a state, one sentence and a link** (issue #2660): the
 * thread page holds everything else, so nothing but the facts that sentence
 * and that link are made of travels here. `open` is how many things the diver
 * still has to finish (their checklist, the medical review, a course's
 * unfinished materials), counted by the sender from the same engine the
 * thread reads.
 */
const tripReminderFields = {
  bookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** What the diver still has to finish, not counting the medical review (its own flag). */
  open: z.number().int().min(0).max(40),
  /** The shop's dock call: the 24-hour sentence names the time to be at the dock, not the departure. */
  dockCallMinutes: z.number().int().min(5).max(180).optional(),
  /** A medical answer waits on a doctor's sign-off; the sentence says so in place of the count. */
  medicalReview: z.boolean().optional(),
  readinessUrl: z.url().max(2_000).optional(),
  /**
   * Whether this reminder may end with the reply line (ADR
   * 20260909-reply-keywords). A fact about the channel — inbound mail needs a
   * receiving domain configured — so the sender decides it and the renderer
   * only obeys.
   */
  replyKeywords: z.boolean().optional(),
  /** A course session: the sentence says it starts, where a fun dive sails. */
  courseSession: z.boolean().optional(),
  /**
   * The fly-safe wait in hours, set only on the night-before reminder for a
   * diver whose last boat with the shop this is (`readReminderFlySafeHours`).
   * The rule in hours, never a clock time (H-20261022-reminder-fly-safe-in): a late boat moves the time.
   */
  flySafeHours: z.number().int().min(12).max(48).optional(),
};

// One literal per cadence so the delivery row's `kind` is the cadence itself,
// which is what dedups a reminder to once-per-booking (src/lib/messages/reminders.ts).
export const tripReminder7dSchema = z.object({
  kind: z.literal("trip_reminder_7d"),
  ...tripReminderFields,
});
export const tripReminder24hSchema = z.object({
  kind: z.literal("trip_reminder_24h"),
  ...tripReminderFields,
  tripId: z.uuid().optional(),
  personId: z.uuid().optional(),
  flySafeExposureId: z.uuid().optional(),
  flySafeAskCrew: z.boolean().optional(),
});

/**
 * **"Your departure moved."** (ux review 2026-10-11, item 1.) The board's move
 * and the trip page's retime both bumped `trips.revision` so subscribed
 * calendars re-alerted, and told no booked diver — "or a diver stands at the
 * dock at the old time", in the code's own words. One message per booked seat,
 * sent by the diver's usual channel after the same eight-second hold every
 * other staff send takes (a held send, kind `trip_rescheduled`).
 *
 * The new time, the meeting point **only when it moved**, and the diver's own
 * trip-prep link. Delivery history is not tracked per seat, so the previous
 * schedule is retained internally for hold coalescing but never stated as one
 * the recipient received. `previousStartsAt` equal to `startsAt` is a notice
 * that only the meeting point moved (#2443): the subject names the place.
 * Addressed to the address on the
 * booking's own person record and nobody else (`src/db/trips/trip-rescheduled.ts`).
 *
 * `revision` is the trip's `revision` after the move, and keys the send: a
 * departure moved twice is news twice, and a retry of one move is one email.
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
  /**
   * Set when the seat moved to another departure rather than the departure
   * moving (ADR 20261013-staff-move-a-seat). It keys the send instead of the
   * revision, which two departures can share.
   */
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
  /**
   * When the diver may fly (`src/lib/safety/fly-safe.ts`); absent when the record
   * cannot honestly say, and then the email says nothing about flying.
   * `reason` picks which sentence the diver reads.
   */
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
  /**
   * The seat this copy is for, which keys a queued retry and binds it to the
   * seat's person and trip, so erasure, merge and a cancel reach the row
   * (issue #3314). `seatId`, not `bookingId`, for the reason
   * `departureNoteSchema` gives: that name makes a kind tracked per booking on
   * `notification_deliveries`, and a hold notice is not.
   */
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

/**
 * **"We're going"**: the hold the crew published is off and the departure
 * sails (notifications-11). Without it a diver heard "on hold" and then
 * nothing until the dock. Keyed like the hold notice, per seat and per clear.
 */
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

/**
 * "This one did not fill, so it is off." The message a diver gets when a
 * departure they booked is cancelled by the minimum-head-count sweep
 * (src/lib/trips/minimum-seats.ts).
 *
 * Deliberately its own kind rather than a reuse of `trip_blowout`. A blow-out
 * is the weather deciding on the morning; this is a deadline the diver was
 * *told about before they paid*, and the message has to say so — "we needed 4
 * and had 2 by the moment we said we would decide" reads as a promise kept,
 * where the blow-out's wording would read as a shop that simply cancelled.
 *
 * Keyed on the trip, so a sweep that somehow ran twice sends once.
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
  /**
   * What happened to this seat's money, same codes as `trip_blowout`. Optional
   * only so a message queued before ADR 20260813-shop-cancellation-refunds-itself
   * still parses on retry; the sweep always states it.
   */
  paymentStory: z.enum(["none", "refunded", "refund_owed", "credit_returned"]).optional(),
  /** Back to the shop's own schedule, to find another day. */
  scheduleUrl: z.url().max(2_000),
});

// The weather blow-out cascade message (docs ADR 20260804-blowout-cascade):
// what happened, the diver's money story as a code (the template picks the
// words), and the alternatives this diver actually qualifies for as links to
// the public booking pages. Carries a bookingId, so delivery is tracked per
// booking like every other trip message; `blowoutDiverId` is the cascade
// row's own id and keys idempotency, so a resumed cascade can never
// double-send one diver's message.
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
  /**
   * Why the shop called it off: the weather, or a repeating trip whose upcoming
   * dates the shop cancelled together (`run_ended`). Optional so a message
   * queued before the cause existed still parses on retry, and reads as the
   * weather it was.
   */
  cause: z.enum(["weather", "run_ended"]).optional(),
  /**
   * The diver's money position, as data. Never an amount.
   *
   * `refunded` — the capture has been reversed to their card, which is what a
   * shop-called cancellation now does by itself
   * (ADR 20260813-shop-cancellation-refunds-itself). `refund_owed` — money was
   * captured and could not be reversed from here (counter payment,
   * disconnected account, Stripe refusal), so the shop owes it by hand.
   * `none` — nothing is owed on this seat.
   *
   * `paid`/`deposit` are the pre-refund codes and stay parseable: a message
   * queued for retry before that change still carries one.
   */
  paymentStory: z.enum(["none", "deposit", "paid", "refunded", "refund_owed", "credit_returned"]),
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
 * **"Your booking is canceled."** One seat, canceled by the diver from their
 * trip-prep link or by the shop from the roster, and what happened to the
 * money, so the diver never has to ask whether a refund is coming.
 *
 * Not the blow-out and not the minimum-head-count sweep: those cancel the
 * whole departure and carry their own message. Keyed on the booking, since a
 * booking is canceled once.
 *
 * The money is a code plus, for a refund, the amount actually reversed —
 * never a figure the template has to work out.
 *
 * - `refunded` — Stripe reversed `amountCents` to the diver's card.
 * - `forfeit` — the shop's cancellation window had closed; nothing comes back.
 * - `shop_will_follow_up` — money was captured and DiveDay could not settle
 *   it here (no window on the trip, a counter payment, a refund that failed or
 *   is still in flight, a crew member without refund permission).
 * - `none` — nothing was captured, so the message says nothing about money.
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
  /**
   * A party lead's cancel: how many of the seats they booked went with it and
   * how many stayed booked (already claimed, or checked in). Counts only; the
   * lead's own page names the seats. Absent when there was no party.
   */
  party: z
    .object({
      cancelled: z.number().int().min(0).max(1_000),
      stayed: z.number().int().min(0).max(1_000),
    })
    .optional(),
  /** Back to the shop's own schedule, to find another day. */
  scheduleUrl: z.url().max(2_000),
});
