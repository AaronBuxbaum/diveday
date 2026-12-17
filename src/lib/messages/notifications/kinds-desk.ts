import { z } from "zod";
import { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { DECLARABLE_CERTIFICATION_LEVELS } from "@/lib/certifications/dive-declaration";
import { CREW_NOTICE_CHANGES } from "@/lib/crew-and-boats/crew-notices";
import { TRIP_CREW_ROLES } from "@/lib/crew-and-boats/crew-roles";
import { GEAR_KIND_ORDER, GEAR_SERVICE_KINDS } from "@/lib/gear/gear";
import { DEPARTURE_NOTE_MAX, departureNoteProblem } from "@/lib/trips/departure-notes";
import {
  calendarDateSchema,
  emailAddressSchema,
  localeSchema,
  tripTitleSchema,
} from "./kind-fields";

/** One piece of customer gear in a bench message: the kind as a code, make and model as typed. */
const customerGearPieceSchema = z.object({
  kind: z.enum(GEAR_KIND_ORDER),
  brandModel: z.string().trim().min(1).max(120).optional(),
});

export type CustomerGearPiece = z.infer<typeof customerGearPieceSchema>;

/**
 * "Your gear is ready" (ADR 20261008-work-order-follow-up): transactional, no unsubscribe. The claimed
 * `noticeId` row holds once-per-move; not queued, since the row records the outcome staff read.
 * `workPerformed` is for the customer; bench notes never reach it.
 */
/**
 * The one correction to a fly-safe wait a diver was told (H-20261022-reminder-fly-safe-in). Once per
 * seat via `bookings.fly_safe_corrected_at`, no link.
 */
export const flySafeCorrectionSchema = z.object({
  kind: z.literal("fly_safe_correction"),
  correctionId: z.uuid().optional(),
  seatId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

/**
 * A note to everyone on a departure, checked by `departureNoteProblem`, carrying only the diver's own
 * `/ready` link. Not queued: a late note is worse than none.
 */
export const departureNoteSchema = z.object({
  kind: z.literal("departure_note"),
  noteId: z.uuid(),
  /** Not `bookingId`: a note is counted on `departure_notes.delivered`, not per booking. */
  seatId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  body: z
    .string()
    .trim()
    .min(1)
    .max(DEPARTURE_NOTE_MAX)
    .refine((body) => departureNoteProblem(body) === null),
  readinessUrl: z.url().max(2_000).optional(),
});

/** Something the crew found aboard, told to the diver once per tap. Not queued. */
export const lostItemFoundSchema = z.object({
  kind: z.literal("lost_item_found"),
  itemId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(120),
  /** When the staffer tapped Tell, so a second tap is a second send. */
  toldAt: z.date(),
});

/** Fixed platform acknowledgment; no submitted names, answers or capability fields. */
export const setupRequestReceiptSchema = z.object({
  kind: z.literal("setup_request_receipt"),
  setupRequestId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
});

export const interestReceivedAckSchema = z.object({
  kind: z.literal("interest_received_ack"),
  interestId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  courseTitle: z.string().trim().min(1).max(200).optional(),
  preferredDate: calendarDateSchema.optional(),
  alternateDate: calendarDateSchema.optional(),
  shopPhone: z.string().trim().min(1).max(40).optional(),
  deskHours: z
    .object({
      opensMinute: z.number().int().min(0).max(1439),
      closesMinute: z.number().int().min(1).max(1440),
    })
    .optional(),
  timezone: z.string().trim().min(1).max(100),
});

/**
 * The month-end files to the shop's bookkeeper (ADR 20261016-bookkeeper-month-end-email), as CSV
 * attachments. Never queued: a row would hold a month of names and money. A failed send releases the claim.
 */
export const bookkeeperMonthEndSchema = z.object({
  kind: z.literal("bookkeeper_month_end"),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  /** The month the files are for, `YYYY-MM`. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  /** `/unsubscribe/<token>`: the bookkeeper's own stop and `List-Unsubscribe` target. */
  stopUrl: z.url().max(2_000),
  attachments: z
    .array(
      z.object({
        /** A file name DiveDay built: letters, digits, dots and dashes, ending `.csv`. */
        fileName: z
          .string()
          .regex(/^[A-Za-z0-9._-]+\.csv$/)
          .max(200),
        content: z.string().max(10_000_000),
      }),
    )
    .min(1)
    .max(3),
});

/** A student's new certification, sent once on the instructor's Certify tap. Not queued. */
export const courseCertifiedSchema = z.object({
  kind: z.literal("course_certified"),
  certificationId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  level: z.enum(DECLARABLE_CERTIFICATION_LEVELS),
  /** The course the shop ran: what the card says, ahead of DiveDay's rung. */
  courseTitle: z.string().trim().min(1).max(200).optional(),
  /** Under 15 on the recorded date, so the card is a Junior card. */
  junior: z.literal(true).optional(),
  /** The course's agency, which issues the card; absent, the message names none. */
  agency: z.enum(CERTIFICATION_AGENCIES).optional(),
  recordedAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** The shop's next public course on from this level; the url is built server-side. */
  nextCourse: z
    .object({
      title: z.string().trim().min(1).max(200),
      url: z.url().max(2_000),
    })
    .optional(),
});

/** A dive package bought for this diver, sent once on the buyer's chosen date (`sendDuePackageGifts`). */
export const packageGiftSchema = z.object({
  kind: z.literal("package_gift"),
  giftId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  buyerName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  packageName: z.string().trim().min(1).max(200),
  diveCount: z.number().int().min(1).max(10_000),
  bookUrl: z.url().max(2_000).optional(),
});

/**
 * What a group's card checkout settled, told to the lead once Stripe says paid; Stripe's settled
 * total, never the asked price. No `bookingId`: it is a receipt for a checkout.
 */
export const partyPaymentReceiptSchema = z.object({
  kind: z.literal("party_payment_receipt"),
  checkoutId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  seats: z.number().int().min(2).max(500),
  amountCents: z.number().int().min(1).max(100_000_000),
  currency: z.string().trim().length(3),
});

/**
 * The public form was tried with the address of someone already holding a seat; the answer goes to
 * that inbox. `heldBookingId`, not `bookingId`: not a tracked delivery. Not queued; throttled per booking.
 */
export const seatAlreadyHeldSchema = z.object({
  kind: z.literal("seat_already_held"),
  heldBookingId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** When the booking was tried; keys the send. */
  requestedAt: z.date(),
});

/**
 * A public party did not book because one member holds a seat. Says neither which member nor that
 * anyone holds a seat, so it cannot answer "is this address booked". Not queued; throttled.
 */
export const partyNotBookedSchema = z.object({
  kind: z.literal("party_not_booked"),
  shopId: z.uuid(),
  tripId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  leadName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  /** When the booking was tried; keys the send. */
  requestedAt: z.date(),
});

export const workOrderReadySchema = z.object({
  kind: z.literal("work_order_ready"),
  noticeId: z.uuid(),
  workOrderId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  ticketNumber: z.number().int().min(1),
  pieces: z.array(customerGearPieceSchema).max(20),
  workPerformed: z.string().trim().min(1).max(4000).optional(),
});

/**
 * A customer piece coming due for service (ADR 20261008-work-order-follow-up): courtesy mail, so it
 * carries `unsubscribeUrl` and the postal footer and respects the opt-out. Not queued.
 */
export const gearServiceDueSchema = z.object({
  kind: z.literal("gear_service_due"),
  noticeId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  diverName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  piece: customerGearPieceSchema,
  clock: z.enum(GEAR_SERVICE_KINDS),
  dueOn: calendarDateSchema,
  unsubscribeUrl: z.url().max(2_000),
});

/**
 * A crew member's boats changed (ADR 20261009-crew-hear-about-their-boats), batched by
 * `src/lib/crew-and-boats/crew-notices.ts`. Staff mail, no delivery row. Not queued: a late retry
 * could put someone on a boat they have left.
 */
export const crewScheduleChangeSchema = z.object({
  kind: z.literal("crew_schedule_change"),
  noticeId: z.uuid(),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  timezone: z.string().trim().min(1).max(100),
  changes: z
    .array(
      z.object({
        change: z.enum(CREW_NOTICE_CHANGES),
        role: z.enum(TRIP_CREW_ROLES).nullable().optional(),
        tripTitle: tripTitleSchema,
        startsAt: z.date(),
        /** On `time_moved`: when it left before the move. */
        previousStartsAt: z.date().optional(),
        tripUrl: z.url().max(2_000),
      }),
    )
    .min(1)
    .max(50),
});

/**
 * The desk pinged when divers write in after hours (`src/lib/messages/desk-hours.ts`). Staff mail,
 * `settingsUrl` is the way out. A count and two links, never the messages: it may land on a shared
 * phone. Not queued.
 */
export const deskAfterHoursSchema = z.object({
  kind: z.literal("desk_after_hours"),
  shopId: z.uuid(),
  personId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  /** How many divers wrote in since the desk closed and are still waiting. */
  waiting: z.number().int().min(1).max(10_000),
  inboxUrl: z.url().max(2_000),
  settingsUrl: z.url().max(2_000),
  pingedAt: z.date(),
});

/**
 * Seats sold since the last pass, at most hourly (glossary "Seat-sold alert"). Staff mail; counts and
 * departures, never divers. One claim (`shops.seat_sold_alerted_through`) is one message. Not queued.
 */
export const seatSoldDigestSchema = z.object({
  kind: z.literal("seat_sold_digest"),
  shopId: z.uuid(),
  personId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  timezone: z.string().trim().min(1).max(64),
  /** The departures that sold, soonest first, with the seats each sold. */
  departures: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        startsAt: z.date(),
        seats: z.number().int().min(1).max(10_000),
      }),
    )
    .min(1)
    .max(40),
  /** Seats sold across departures the list above does not show, if the pass sold on more than forty. */
  moreSeats: z.number().int().min(0).max(100_000),
  boardUrl: z.url().max(2_000),
  settingsUrl: z.url().max(2_000),
  throughAt: z.date(),
});

/**
 * Stripe turned the shop's card payments off: one email per owner per change of state, claimed by
 * `payments_restricted_at` so a redelivered webhook sends nothing. Staff mail.
 */
export const stripePaymentsRestrictedSchema = z.object({
  kind: z.literal("stripe_payments_restricted"),
  shopId: z.uuid(),
  personId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  settingsUrl: z.url().max(2_000),
  /** The claim's own time, so a later restriction is a different message. */
  restrictedAt: z.date(),
});

/**
 * A diver asked to move a seat on a departure within 24 hours (`alertStaffToMoveAsk`). Staff mail;
 * the departure and a link, never the diver or their words. Not queued.
 */
export const moveAskSoonSchema = z.object({
  kind: z.literal("move_ask_soon"),
  shopId: z.uuid(),
  personId: z.uuid(),
  messageId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120),
  shopName: z.string().trim().min(1).max(120),
  tripTitle: tripTitleSchema,
  startsAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
  inboxUrl: z.url().max(2_000),
  askedAt: z.date(),
});

/** The confirmation link a bookkeeper's address receives before any month-end file goes to it. */
export const bookkeeperConfirmationSchema = z.object({
  kind: z.literal("bookkeeper_confirmation"),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  confirmUrl: z.url().max(2_000),
  expiresAt: z.date(),
  timezone: z.string().trim().min(1).max(100),
});

/**
 * What every owner hears about the bookkeeper's address: set, changed, vouched, confirmed, removed, and
 * each send. With no owner login it goes to managers or the confirmed contact address.
 */
export const bookkeeperNoticeSchema = z.object({
  kind: z.literal("bookkeeper_notice"),
  shopId: z.uuid(),
  personId: z.uuid().nullable(),
  to: emailAddressSchema,
  locale: localeSchema,
  recipientName: z.string().trim().min(1).max(120).nullable(),
  shopName: z.string().trim().min(1).max(120),
  reportsUrl: z.url().max(2_000),
  event: z.enum(["set", "changed", "vouched", "cleared", "confirmed", "sent", "bounced"]),
  /** On `cleared`: the bookkeeper's own stop link, or an erasure; absent when staff removed it. */
  by: z.enum(["recipient", "erasure"]).optional(),
  /** The bookkeeper's address: absent on a `cleared` by staff or by erasure. */
  email: emailAddressSchema.optional(),
  /** Who saved it: on `set`, `changed`, `vouched` and a staff `cleared`. */
  actorName: z.string().trim().min(1).max(120).optional(),
  /** `YYYY-MM`, on `sent`. */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  /** When it happened: one email per owner per event. */
  at: z.date(),
});
