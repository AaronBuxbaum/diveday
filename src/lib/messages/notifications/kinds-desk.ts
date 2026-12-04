import { z } from "zod";
import { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { DECLARABLE_CERTIFICATION_LEVELS } from "@/lib/certifications/dive-declaration";
import { CREW_NOTICE_CHANGES, CREW_TRIP_ROLES } from "@/lib/crew-and-boats/crew-notices";
import { GEAR_KIND_ORDER, GEAR_SERVICE_KINDS } from "@/lib/gear/gear";
import { DEPARTURE_NOTE_MAX, departureNoteProblem } from "@/lib/trips/departure-notes";
import {
  calendarDateSchema,
  emailAddressSchema,
  localeSchema,
  tripTitleSchema,
} from "./kind-fields";

/**
 * One piece of a customer's own gear, named in a bench message: the kind as a
 * code (the renderer picks the word in the recipient's language) and the make
 * and model as the shop typed it.
 */
const customerGearPieceSchema = z.object({
  kind: z.enum(GEAR_KIND_ORDER),
  brandModel: z.string().trim().min(1).max(120).optional(),
});

export type CustomerGearPiece = z.infer<typeof customerGearPieceSchema>;

/**
 * **"Your gear is ready"** (ADR 20261008-work-order-follow-up): sent once when
 * a customer's service ticket moves to ready, and again only when a staffer
 * presses Resend. Transactional — the customer left their regulator with the
 * shop and is waiting to hear — so it carries no unsubscribe link.
 *
 * `noticeId` is the `customer_gear_notices` row claimed before the send, which
 * is what holds "once per move to ready"; the key below only keeps one call
 * from doubling. Not queued for retry (`notificationIsQueueable`): the notice
 * row records the outcome staff read on the ticket, and a queue that delivered
 * it later would leave that row saying it failed beside a Resend button.
 *
 * `workPerformed` is the technician's words *for the customer*; the bench
 * notes never reach this payload.
 */
/**
 * **The one correction to a fly-safe wait a diver was told** (issue #2927).
 * The night-before email said the rule in hours (H-20261022-reminder-fly-safe-in); a departure marked
 * as decompression diving after it went out leaves that figure wrong. One
 * line per seat, once, and no link: the diver's next step is to ask the
 * crew. `seatId`, not `bookingId`, for the reason `departureNoteSchema`
 * gives: the seat's own row (`bookings.fly_safe_corrected_at`) is what keeps
 * it to one, not `notification_deliveries`.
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
 * **A note to everyone on a departure** (batch 4, J4): the staffer's own short
 * line, checked before it was held (`departureNoteProblem`), and the diver's
 * own `/ready` link — the one link it may carry. One send per note per seat.
 * Not queued: a note about this morning's parking that arrives an hour late
 * is worse than none, and `departure_notes.delivered` says how many went.
 */
export const departureNoteSchema = z.object({
  kind: z.literal("departure_note"),
  noteId: z.uuid(),
  /**
   * The seat this copy is for. Deliberately not `bookingId`: that name makes a
   * kind tracked per booking on `notification_deliveries`, and a note is
   * counted on its own row instead (`departure_notes.delivered`).
   */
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

/**
 * **Something the crew found aboard** (batch 4, J2), told to the diver it was
 * found with, once per tap. Not queued, for the reason the ready-for-pickup
 * message is not.
 */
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

/**
 * **A date request, acknowledged to the diver who sent it** (third UX review,
 * item 13). Addressed to the address the public form took, so it carries
 * nothing the diver typed: the course title is the shop's, the dates are
 * parsed calendar days, and the phone and hours are the shop's own
 * (`interestReceivedAckEmail`).
 */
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
 * **The month-end files, to the shop's bookkeeper** (fifth loop, item 35; ADR
 * 20261016-bookkeeper-month-end-email). On the 2nd, the previous month's
 * report, orders and crew sheet as CSV attachments, to the one address
 * outside the shop's accounts that an owner or manager set behind the export
 * step-up. The files ride inside this payload, so it is never queued
 * (`notificationIsQueueable`): a queued row would hold a month of diver names
 * and money in the database for the length of its retries. A send that fails
 * releases the month's claim and the next day's pass tries again.
 */
export const bookkeeperMonthEndSchema = z.object({
  kind: z.literal("bookkeeper_month_end"),
  shopId: z.uuid(),
  to: emailAddressSchema,
  locale: localeSchema,
  shopName: z.string().trim().min(1).max(120),
  /** The month the files are for, `YYYY-MM`. */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  /**
   * `/unsubscribe/<token>`: the bookkeeper's own stop (second-pass N1), and
   * the `List-Unsubscribe` target. Minted with this month's claim.
   */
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

/**
 * **A student's certification, told to the student** (third UX review, item
 * 14). Sent once, when the instructor's Certify tap writes a new level card
 * (`issueShopCertification` refuses a level the diver already holds, so a
 * second tap sends nothing). Not queued, for the reason the lost-item message
 * is not: a courtesy that missed its moment is not owed a retry row.
 */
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

/**
 * **A dive package someone bought for this diver** (issue #4629). Sent once,
 * on the date the buyer chose in the shop's zone, by the shop tick
 * (`sendDuePackageGifts`), which claims the gift row before the send. The
 * dives are already on the recipient's email; there is nothing to claim.
 */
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
 * **What a group's card checkout settled, told to the lead** (#2566). The
 * booking confirmation goes out before Stripe reports the payment, so it can
 * never carry the group total; this follows once Stripe says paid. One short
 * receipt, keyed on the checkout, sent by the webhook on the call that
 * completes it. The figure is Stripe's own settled total, never the asked
 * price. Carries no `bookingId` on purpose: the delivery table is per booking
 * and kind, and this is a receipt for a checkout.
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
 * **The public booking form was tried with the address of someone who already
 * holds a seat on the departure** (#2691). The form lands on a neutral page,
 * so the answer goes here, to the inbox that owns the seat. Carries
 * `heldBookingId`, not `bookingId`, on purpose: it is a note about an attempt,
 * not a delivery tracked on that booking. Not queued; the sender throttles it
 * per booking.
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
 * **A public booking party did not book, because one member already holds a
 * seat on the departure** (#2691, Aaron's 2026-10-24 decision). The data layer
 * rolls back the whole party, and the form lands on a neutral page that names
 * nobody, so the lead hears the outcome here, by email. The words say neither
 * which member nor that anyone holds a seat (security review): the lead's
 * address is whatever was typed, so the note must not answer "is this address
 * booked" either. Not queued; the sender throttles it per lead and departure.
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
 * **A customer piece coming due for service** (ADR
 * 20261008-work-order-follow-up; owner decision 2026-10-08): about a month
 * before the date, once per piece per clock per date, unless the piece's
 * reminders are off. Courtesy mail rather than transactional — nobody asked
 * for it this time — so it carries `unsubscribeUrl` (and with it the postal
 * footer) and is never sent to a person who turned optional email off.
 * Not queued, for the reason the ready message is not.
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
 * **A crew member's boats changed** (ADR 20261009-crew-hear-about-their-boats):
 * put on a departure, taken off one, or an answer to their own ask — netted
 * and batched by `src/lib/crew-and-boats/crew-notices.ts`, so a copied week is one message.
 *
 * Staff mail, in the staffer's own locale. No `bookingId`, so no delivery row
 * and no `notification_kind` value. `noticeId` is the newest `crew_notices`
 * row the message settles. Not queued (`notificationIsQueueable`): a day-late
 * retry could tell somebody they are on a boat they have since come off.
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
        role: z.enum(CREW_TRIP_ROLES).nullable().optional(),
        tripTitle: tripTitleSchema,
        startsAt: z.date(),
        /** On `time_moved`: when it left before the move (#2283). */
        previousStartsAt: z.date().optional(),
        tripUrl: z.url().max(2_000),
      }),
    )
    .min(1)
    .max(50),
});

/**
 * **The desk is pinged when divers write in after hours** (D4, Aaron
 * 2026-10-09; `src/lib/messages/desk-hours.ts`). Staff operational mail to a staffer who
 * asked for it (or whose role defaults to it), so no unsubscribe and no postal
 * footer: `settingsUrl` is the way out, the same footing as the Monday email.
 *
 * **A count and two links, never the messages.** No sender, no subject, no
 * body: the mail lands in a personal inbox that may sit on a shared phone, and
 * everything a diver wrote stays behind the Inbox's own sign-in.
 *
 * `pingedAt` is the claim on `user_accounts.after_hours_pinged_at` that let
 * this send. Not queued (`notificationIsQueueable`): a ping that arrived an
 * hour late would only repeat what the next one says.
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
 * **Seats sold since the last pass** (loop 5, row 8; glossary "Seat-sold
 * alert"): one email an hour, at most, to an owner or manager of a shop that
 * switched it on, with the count for each departure. Staff operational mail
 * on the desk-ping footing: no unsubscribe, and `settingsUrl` (the Features
 * page) is the way out.
 *
 * **Counts and departures, never divers.** No name, no amount: the mail
 * lands in a personal inbox that may sit on a shared phone. `throughAt` is
 * the claim on `shops.seat_sold_alerted_through` that let this send, so one
 * claim is one message per person. Not queued (`notificationIsQueueable`): an
 * hour-old buzz is not worth a row, and the next pass says what is true then.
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
 * **Stripe has turned the shop's card payments off** (batch 6 item 8): one
 * email to each owner per change of state, claimed by
 * `shop_stripe_accounts.payments_restricted_at` (`applyStripeAccountStatus`),
 * so a redelivered `account.updated` sends nothing. Bookings already fall back
 * to paying at the shop; this tells the owner why, and where to look. Staff
 * operational mail: no unsubscribe, no postal footer.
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
 * **A diver asked to move a seat on a departure leaving within a day** (issue
 * #2667, decided by Aaron 2026-10-17; `alertStaffToMoveAsk`,
 * src/features/bookings/move-ask-alerts.ts). One email to each owner and manager login, only
 * when the departure is within 24 hours; farther out the Inbox is enough.
 * Staff operational mail: no unsubscribe, no postal footer, the same footing
 * as `stripe_payments_restricted`.
 *
 * **The departure and a link, never the diver or their words**, the desk
 * ping's rule: the mail lands in a personal inbox that may sit on a shared
 * phone, and who asked and what they wrote stay behind the Inbox's sign-in.
 *
 * `askedAt` is the ask's own filing time, so an ask filed anew after it was
 * answered is a different message. Not queued: after the boat leaves it says
 * nothing a staffer can act on.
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

/**
 * **The link a bookkeeper's address receives before any month-end file goes
 * to it** (security review B1; the shore contact's confirmation is the
 * model). From the shop, in the shop's language, with no files: it says what
 * agreeing means and that ignoring it sends nothing.
 */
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
 * **What every owner hears about the bookkeeper's address** (security review
 * B1 and F1, second pass): that it was set, changed, vouched for, confirmed
 * or removed, and by whom, and one line on each month-end send naming where
 * the files went. Staff operational mail, from DiveDay. A shop with no owner
 * login sends it to its managers or its confirmed contact address (N5): the
 * last has no person and no name.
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
