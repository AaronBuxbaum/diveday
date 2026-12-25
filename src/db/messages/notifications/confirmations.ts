import { and, eq } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingRecipient } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { settledPartyPayment } from "@/db/money/checkouts";
import { paidOnlyExtras } from "@/db/money/seat-fare";
import {
  bookingPayments,
  bookings,
  courses,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { codeForConfirmation } from "@/db/training/course-codes";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  readinessLinkPath,
  readinessWaiverLinkPath,
  seatAddressIsLeadTyped,
} from "@/lib/bookings/booking-capabilities";
import {
  confirmationExtras,
  type Notification,
  type NotificationProvider,
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { readLearningMaterials } from "@/lib/training/courses";
import { sendAndRecordNotification } from "./delivery";

/**
 * The seat whose release a confirmation carries as its Sign step: the mail
 * builds it on its own readiness link, and only for this holder on this
 * departure.
 */
export type ConfirmationSignStep = { personId: string; tripId: string };

/**
 * Re-send a booking confirmation from stored booking/trip/shop data. Only
 * confirmations are retryable: a waiver link's one-time token is never stored,
 * so re-sending a waiver means issuing a fresh link, not a retry.
 */
export async function retryBookingConfirmation(
  db: AppDb,
  shopId: string,
  bookingId: string,
  provider?: NotificationProvider,
  /** The seat's release to carry as the confirmation's Sign step (`resendConfirmationWithWaiver`). */
  signStep?: ConfirmationSignStep,
) {
  return sendStoredBookingConfirmation(db, shopId, bookingId, { provider, signStep });
}

/**
 * The booking confirmation for a seat someone has just claimed from a party
 * link: the claimant is shown a page that says to check their email,
 * and this is the email, carrying their own prep link and, when a release is
 * owed, its Sign step (`confirmClaimedSeat`). A first send, not a
 * retry. Returns null, and sends nothing, for a booking with no address.
 */
export async function sendClaimedSeatConfirmation(
  db: AppDb,
  shopId: string,
  bookingId: string,
  options: { signStep?: ConfirmationSignStep | null; provider?: NotificationProvider } = {},
) {
  return sendStoredBookingConfirmation(db, shopId, bookingId, options);
}

/**
 * The booking confirmation for a student a staffer seated on a course session
 * whose course carries learning materials (ADR 20261008-course-learning-materials).
 * A staff seating otherwise sends only the waiver-on-join, so without this the
 * student would first hear of the eLearning a week out. Returns null, and sends
 * nothing, for a fun dive, a course with no materials, or a diver with no email.
 */
export async function sendCourseSeatConfirmation(
  db: AppDb,
  shopId: string,
  bookingId: string,
  provider?: NotificationProvider,
) {
  return sendStoredBookingConfirmation(db, shopId, bookingId, {
    provider,
    onlyWithMaterials: true,
  });
}

/**
 * **A diver the desk books for a later day hears what an online booker hears**.
 * A phone booking, a seat made from a date request
 * or a weekly regular put on next Saturday used to get only the waiver
 * request, and nothing at all when a signature was already on file: no date,
 * no dock time, no meeting point, no `/ready` link until the seven-day
 * reminder. The same confirmation `bookSpot` sends, built from the stored
 * rows, with the diver's waiver riding in it as its first step when one is
 * owed (`openJoinSignStep`), so one seating is still one email. Null when
 * the diver has no address on file.
 */
export async function sendStaffSeatingConfirmation(
  db: AppDb,
  shopId: string,
  bookingId: string,
  options: {
    signStep: ConfirmationSignStep | null;
    provider?: NotificationProvider;
  },
) {
  return sendStoredBookingConfirmation(db, shopId, bookingId, {
    provider: options.provider,
    signStep: options.signStep,
  });
}

async function sendStoredBookingConfirmation(
  db: AppDb,
  shopId: string,
  bookingId: string,
  options: {
    provider?: NotificationProvider;
    onlyWithMaterials?: boolean;
    /** The diver's release, when it rides in this confirmation as its Sign step. */
    signStep?: ConfirmationSignStep | null;
  },
) {
  const loadRows = (executor: DbExecutor) =>
    executor
      .select({
        booking: bookings,
        person: bookingRecipient(peopleWithRemoved),
        trip: tripsWithDeleted,
        shop: shops,
        course: courses,
        /** Who took the money, when anyone has: "stripe" is a card checkout. */
        paymentProvider: bookingPayments.provider,
        paidByHandToo: bookingPayments.alsoByHand,
        paidOnlyExtras,
      })
      .from(bookings)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        and(
          eq(peopleWithRemoved.id, bookings.personId),
          eq(peopleWithRemoved.shopId, bookings.shopId),
        ),
      )
      .innerJoin(
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
      )
      .innerJoin(shops, eq(shops.id, bookings.shopId))
      .leftJoin(
        courses,
        and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, bookings.shopId)),
      )
      .leftJoin(
        bookingPayments,
        and(
          eq(bookingPayments.bookingId, bookings.id),
          eq(bookingPayments.shopId, bookings.shopId),
        ),
      )
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
      .limit(1);

  // Establish the identity observed by the caller. The fenced read below
  // refreshes all message fields, while these ids make a move between reads a
  // refusal instead of silently retargeting a confirmation.
  const [observed] = await loadRows(db);
  if (!observed?.person.email) return null;
  return withErasureCoordinatedBookingSend(
    db,
    {
      shopId,
      bookingId,
      expectedPersonId: observed.person.id,
      expectedTripId: observed.trip.id,
      expectedEmail: observed.person.email,
    },
    async (tx) => {
      const [row] = await loadRows(tx);
      if (!row?.person.email) return null;
      const learningMaterials = readLearningMaterials(row.course?.learningMaterials);
      const elearningCode = row.course
        ? await codeForConfirmation(tx, {
            shopId,
            bookingId: row.booking.id,
            sellsElearning: (row.course.eLearningPriceCents ?? 0) > 0,
          })
        : null;
      if (options.onlyWithMaterials && learningMaterials.length === 0 && !elearningCode) {
        return null;
      }
      const origin = publicAppUrl();
      // A Sign step opened for someone else's seat, or another departure, is
      // never this mail's: the readiness link below opens only this seat.
      const signs =
        options.signStep?.personId === row.person.id && options.signStep.tripId === row.trip.id;
      // A minor's seat whose address the party's lead typed gets no
      // readiness link: the mail goes without one, and without
      // the Sign step, which the lead or the desk signs with a guardian.
      const waiverOnly = seatAddressIsLeadTyped(row.booking);
      const readinessCapability =
        origin && !waiverOnly
          ? await issueBookingCapability(tx, {
              shopId,
              bookingId: row.booking.id,
              purpose: "readiness",
              expectedPersonId: observed.person.id,
              expectedTripId: observed.trip.id,
              delivered: true,
            })
          : null;
      if (origin && !waiverOnly && !readinessCapability) return null;
      const notification: Notification = {
        kind: "booking_confirmation",
        bookingId: row.booking.id,
        shopId,
        to: row.person.email,
        // Staff press the button, but the diver reads the mail — so this is the
        // diver's own recorded locale, never the staff member's request
        // (docs ADR 20260731-per-person-notification-locale).
        locale: recipientLocale(row.person.locale, row.shop.defaultLocale),
        diverName: row.person.fullName,
        shopName: row.shop.name,
        tripTitle: row.trip.title,
        startsAt: row.trip.startsAt,
        endsAt: row.trip.endsAt,
        timezone: row.shop.timezone,
        dockCallMinutes: row.shop.dockCallMinutes,
        ...(row.course ? { courseSession: true } : {}),
        readinessUrl: readinessCapability
          ? new URL(readinessLinkPath(readinessCapability.token), `${origin}/`).toString()
          : undefined,
        // The Sign step is the readiness link's own: no waiver link.
        ...(signs && readinessCapability
          ? {
              waiverUrl: new URL(
                readinessWaiverLinkPath(readinessCapability.token),
                `${origin}/`,
              ).toString(),
            }
          : {}),
        ...(learningMaterials.length > 0 ? { learningMaterials } : {}),
        ...(elearningCode ? { elearningCode } : {}),
        // The same where, calendar, money and window the booking-time send
        // carried. Online when a card
        // checkout took this seat's money; otherwise it is owed at the shop.
        ...confirmationExtras({
          shop: row.shop,
          trip: row.trip,
          course: row.course,
          participantType: row.booking.participantType,
          chargesOnline:
            row.paymentProvider === "stripe" && !row.paidByHandToo && !row.paidOnlyExtras,
          origin,
          // What the party's card checkout settled, for the lead.
          partyPaid:
            row.paymentProvider === "stripe" && !row.paidByHandToo
              ? await settledPartyPayment(tx, shopId, row.booking.id)
              : null,
        }),
        // A staff-triggered resend is a new logical send, not a replay of the
        // original booking confirmation's provider idempotency key.
        confirmedAt: nowDate(),
      };
      const delivery = await sendAndRecordNotification(tx, notification, {
        provider: options.provider,
        signal: notificationProviderSignal(),
      });
      // Whether the mail rendered the Sign step, read off the notification it
      // built: a caller records "emailed" evidence only on this, never on "sent"
      // alone (a seat moved between the caller's read and the fenced one gets a
      // confirmation with no step).
      return { ...delivery, carriedSignStep: notification.waiverUrl !== undefined };
    },
  );
}
