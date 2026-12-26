import { eq, sql } from "drizzle-orm";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import type { AppDb } from "@/db/client";
import { welcomeCueInputsByBooking } from "@/db/day/welcome-cues";
import { nitroxCardOnFilePersonIds, verifiedNitroxPersonIds } from "@/db/gear/nitrox";
import { fitConfirmationForDiver, getRentalFit } from "@/db/gear/rental-fit";
import { getPendingMoveAsk } from "@/db/messages/inbound-messages";
import { depositBalanceOf } from "@/db/money/checkouts";
import { getBookingPayment } from "@/db/money/payments";
import { getShopStripeAccount } from "@/db/money/stripe-accounts";
import { asBoolean } from "@/db/platform/sql-values";
import {
  bookings,
  cards,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema/index";
import { courseCodesByBooking } from "@/db/training/course-codes";
import { payByDeadline } from "@/db/trips/group-hold-lapse";
import { asDayWindows } from "@/db/trips/trip-meeting-windows";
import { getTripWithBookedOnce } from "@/db/trips/trips";
import { getHelpRequestForBooking } from "@/features/messages/help-requests";
import { getOrderBookingContext } from "@/features/money/order-booking";
import { courseMaterialsDoneByPerson } from "@/features/training/course-materials";
import { firstActiveIntroCourse, hasActiveRefresherCourse } from "@/features/training/courses";
import { noCertificationStands } from "@/lib/boarding/readiness";
import { reEntryWindowOpen } from "@/lib/training/re-entry";
import { hasSailed } from "@/lib/trips/trips";

export const meetingDayRows = sql`(
        select json_agg(
          json_build_object('startsAt', d.starts_at, 'endsAt', d.ends_at) order by d.day_number
        )
        from ${tripScheduleDays} d
        where d.trip_id = ${tripsWithDeleted.id}
      )`
  .mapWith(asDayWindows)
  .nullable();

async function readySeatRow(db: AppDb, bookingId: string) {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      groupHoldUntil: bookings.groupHoldUntil,
      payByDeadline,
      tripId: bookings.tripId,
      personId: bookings.personId,
      wantsNitrox: bookings.wantsNitrox,
      participantType: bookings.participantType,
      trainingEnrollmentBookingId: bookings.trainingEnrollmentBookingId,
      lastDivedBand: bookings.lastDivedBand,
      welcomeSharedAt: bookings.welcomeSharedAt,
      welcomeHello: bookings.welcomeHello,
      courseMaterialsDoneAt: bookings.courseMaterialsDoneAt,
      diveIntent: bookings.diveIntent,
      reEntryAsk: bookings.reEntryAsk,
      hotelPickupLocation: bookings.hotelPickupLocation,
      dietaryNote: bookings.dietaryNote,
      pickupTime: bookings.pickupTime,
      status: bookings.status,
      checkedIn: seatCheckedIn,
      runningLateAt: bookings.runningLateAt,
      bookingCreatedAt: bookings.createdAt,
      carriedFactsConfirmedAt: bookings.carriedFactsConfirmedAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      partyLeadBookingId: bookings.partyLeadBookingId,
      slug: shops.slug,
      defaultLocale: shops.defaultLocale,
      currency: shops.currency,
      contactEmail: shops.contactEmail,
      contactPhone: shops.contactPhone,
      addressStreet: shops.addressStreet,
      addressLocality: shops.addressLocality,
      addressRegion: shops.addressRegion,
      addressPostalCode: shops.addressPostalCode,
      addressCountry: shops.addressCountry,
      rentalItems: shops.rentalItems,
      rentalPricing: shops.rentalPricing,
      dockCallMinutes: shops.dockCallMinutes,
      walletPassesEnabled: shops.walletPassesEnabled,
      offersHotelPickup: shops.offersHotelPickup,
      helpRequestsOn: shops.helpRequestsEnabled,
      deskPayment: shops.deskPayment,
      personEmail: peopleWithRemoved.email,
      emergencyContactName: peopleWithRemoved.emergencyContactName,
      emergencyContactPhone: peopleWithRemoved.emergencyContactPhone,
      noCertificationDeclaredAt: peopleWithRemoved.noCertificationDeclaredAt,
      noCertificationClearedAt: peopleWithRemoved.noCertificationClearedAt,
      tripStartsAt: tripsWithDeleted.startsAt,
      tripCourseId: tripsWithDeleted.courseId,
      meetingDayRows,
      tripLunchAboard: tripsWithDeleted.lunchAboard,
      // Any live card, verified or not: whether a course student packs a logbook. A suggestion, never a gate.
      holdsAnyCertification:
        sql`exists (select 1 from ${cards} where ${cards.shopId} = ${bookings.shopId} and ${cards.personId} = ${bookings.personId} and ${cards.deletedAt} is null)`.mapWith(
          asBoolean,
        ),
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(eq(bookings.id, bookingId))
    .limit(1);
  return row;
}

type ReadySeatRow = NonNullable<Awaited<ReturnType<typeof readySeatRow>>>;

async function seatMoney(db: AppDb, shopId: string, bookingId: string) {
  const payment = await getBookingPayment(db, shopId, bookingId);
  const depositPaid = payment?.status === "deposit_paid";
  return {
    payment,
    depositBalance: depositPaid ? await depositBalanceOf(db, shopId, bookingId) : null,
    deskBalanceCents:
      depositPaid && payment.alsoByHand
        ? ((await getOrderBookingContext(db, shopId, bookingId))?.balanceOwedCents ?? null)
        : null,
  };
}

// Asked only when this seat carries no materials mark of its own.
async function materialsDoneOnAnotherSeat(db: AppDb, row: ReadySeatRow): Promise<boolean> {
  if (
    row.courseMaterialsDoneAt !== null ||
    row.tripCourseId === null ||
    row.identityUnconfirmedAt !== null
  )
    return false;
  const done = await courseMaterialsDoneByPerson(db, {
    shopId: row.shopId,
    courseId: row.tripCourseId,
    personIds: [row.personId],
    around: row.tripStartsAt,
  });
  return done.has(row.personId);
}

/** Everything `getReadyPageData` reads beside the readiness detail. Null when the booking or trip is gone. */
export async function readyPageReads(db: AppDb, bookingId: string, now: Date) {
  const row = await readySeatRow(db, bookingId);
  if (!row) return null;

  // Both offer gates are answered from rows in hand; the refresher lookup runs only for the few who reach it.
  const reEntryOffersOpen =
    row.diveIntent === "easing_back" && reEntryWindowOpen(row.tripStartsAt, now);

  const [
    trip,
    refresherCourseOffered,
    introCourse,
    materialsDoneElsewhere,
    rentalFit,
    helpRequest,
    money,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    pendingMoveAsk,
    elearningCode,
  ] = await Promise.all([
    getTripWithBookedOnce(db, row.shopId, row.tripId),
    reEntryOffersOpen ? hasActiveRefresherCourse(db, row.shopId) : false,
    // Only while the diver's "I'm not certified yet" stands.
    noCertificationStands(row) ? firstActiveIntroCourse(db, row.shopId) : null,
    materialsDoneOnAnotherSeat(db, row),
    getRentalFit(db, row.shopId, row.personId),
    getHelpRequestForBooking(db, row.shopId, bookingId, now),
    seatMoney(db, row.shopId, bookingId),
    getShopStripeAccount(db, row.shopId),
    verifiedNitroxPersonIds(db, row.shopId),
    nitroxCardOnFilePersonIds(db, row.shopId),
    // The manifest's reader, so "First dive with us" means the same thing everywhere.
    welcomeCueInputsByBooking(db, row.shopId, row.tripId, now, { diveDayCounts: false }),
    fitConfirmationForDiver(db, row.shopId, row.personId),
    // Read here with the rest to save round trips. A held or unreleasable seat never shows it (H-20261014-ask-to-move).
    row.status === "booked" &&
    !row.checkedIn &&
    !hasSailed(row.tripStartsAt, now) &&
    row.identityUnconfirmedAt === null
      ? getPendingMoveAsk(db, { shopId: row.shopId, bookingId, knownTripId: row.tripId })
      : null,
    row.tripCourseId !== null
      ? courseCodesByBooking(db, { shopId: row.shopId, bookingIds: [bookingId] }).then(
          (codes) => codes.get(bookingId) ?? null,
        )
      : null,
  ]);
  if (!trip) return null;
  // Every departure's days, so a multi-day run lists its days and hours.
  const meetingDays = row.meetingDayRows ?? [];
  return {
    row,
    trip,
    refresherCourseOffered,
    introCourse,
    reEntryOffersOpen,
    rentalFit,
    helpRequest,
    ...money,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    materialsDoneElsewhere,
    pendingMoveAsk,
    elearningCode,
    meetingDayCount: row.tripCourseId !== null ? meetingDays.length : 0,
    meetingDays,
  };
}

export type ReadyPageReads = NonNullable<Awaited<ReturnType<typeof readyPageReads>>>;
