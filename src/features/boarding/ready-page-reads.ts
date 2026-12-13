import { eq, sql } from "drizzle-orm";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import type { AppDb } from "@/db/client";
import { welcomeCueInputsByBooking } from "@/db/day/welcome-cues";
import { nitroxCardOnFilePersonIds, verifiedNitroxPersonIds } from "@/db/gear/nitrox";
import { fitConfirmationForDiver, getRentalFit } from "@/db/gear/rental-fit";
import { getPendingMoveAsk } from "@/db/messages/inbound-messages";
import { getBookingPayment } from "@/db/money/payments";
import { getShopStripeAccount } from "@/db/money/stripe-accounts";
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
import { getTripWithBookedOnce } from "@/db/trips/trips";
import { getHelpRequestForBooking } from "@/features/messages/help-requests";
import { courseMaterialsDoneByPerson } from "@/features/training/course-materials";
import { firstActiveIntroCourse, hasActiveRefresherCourse } from "@/features/training/courses";
import { noCertificationStands } from "@/lib/boarding/readiness";
import { reEntryWindowOpen } from "@/lib/training/re-entry";
import { hasSailed } from "@/lib/trips/trips";

export const meetingDayRows = sql<{ startsAt: string; endsAt: string }[] | null>`(
        select json_agg(
          json_build_object('startsAt', d.starts_at, 'endsAt', d.ends_at) order by d.day_number
        )
        from ${tripScheduleDays} d
        where d.trip_id = ${tripsWithDeleted.id}
      )`;

/**
 * Everything `getReadyPageData` reads beside the readiness detail: the booking
 * row, then one fan-out of the trip and the rest. Null when the booking or its
 * trip is gone.
 */
export async function readyPageReads(db: AppDb, bookingId: string, now: Date) {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      groupHoldUntil: bookings.groupHoldUntil,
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
      turnedAwayAt: bookings.turnedAwayAt,
      runningLateAt: bookings.runningLateAt,
      bookingCreatedAt: bookings.createdAt,
      carriedFactsConfirmedAt: bookings.carriedFactsConfirmedAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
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
      personLocale: peopleWithRemoved.locale,
      emergencyContactName: peopleWithRemoved.emergencyContactName,
      emergencyContactPhone: peopleWithRemoved.emergencyContactPhone,
      noCertificationDeclaredAt: peopleWithRemoved.noCertificationDeclaredAt,
      noCertificationClearedAt: peopleWithRemoved.noCertificationClearedAt,
      tripStartsAt: tripsWithDeleted.startsAt,
      tripCourseId: tripsWithDeleted.courseId,
      // The departure's meeting days in this same statement, in day
      // order, so the masthead's day list costs no read of its own.
      meetingDayRows,
      tripLunchAboard: tripsWithDeleted.lunchAboard,
      // Any live card of any kind, verified or not: whether a course student
      // has dives to log (`packsLogbook`). A nitrox or Deep card
      // is a certified diver too. A suggestion, never a gate, so it reads every
      // kind. In this row rather than a query of its own, so the page stays
      // inside its round-trip budget.
      holdsAnyCertification: sql<boolean>`exists (select 1 from ${cards} where ${cards.shopId} = ${bookings.shopId} and ${cards.personId} = ${bookings.personId} and ${cards.deletedAt} is null)`,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(eq(bookings.id, bookingId))
    .limit(1);
  if (!row) return null;

  // The trip and the refresher flag need only the booking row's columns, so
  // they ride the fan-out below rather than going first.

  // **D18's offers, and the one query they are worth.** Inside 24 hours of a
  // departure nobody at the shop can act on an ask, and a diver who has not
  // said they are easing back was never offered one — so both gates are
  // answered from rows already in hand, and the refresher-course lookup only
  // runs for the small set of divers who reach the third offer.
  const reEntryOffersOpen =
    row.diveIntent === "easing_back" && reEntryWindowOpen(row.tripStartsAt, now);

  const [
    trip,
    refresherCourseOffered,
    introCourse,
    materialsDoneElsewhere,
    rentalFit,
    helpRequest,
    payment,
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
    // Only for a diver whose "I'm not certified yet" stands: the one door the
    // certification step opens for them.
    noCertificationStands(row) ? firstActiveIntroCourse(db, row.shopId) : null,
    // Someone marked this student's materials done on another departure of the
    // same course; asked only when this seat carries no mark of its own.
    row.courseMaterialsDoneAt === null && row.tripCourseId !== null
      ? courseMaterialsDoneByPerson(db, {
          shopId: row.shopId,
          courseId: row.tripCourseId,
          personIds: [row.personId],
          around: row.tripStartsAt,
        }).then((done) => done.has(row.personId))
      : false,
    getRentalFit(db, row.shopId, row.personId),
    getHelpRequestForBooking(db, row.shopId, bookingId, now),
    getBookingPayment(db, row.shopId, bookingId),
    getShopStripeAccount(db, row.shopId),
    verifiedNitroxPersonIds(db, row.shopId),
    nitroxCardOnFilePersonIds(db, row.shopId),
    // The same reader the manifest uses, so "First dive with us" means the
    // same thing on the diver's own page as it does under their name at the
    // rail.
    welcomeCueInputsByBooking(db, row.shopId, row.tripId, now, { diveDayCounts: false }),
    // Recall, not inference: who kept this diver's fit after a previous trip.
    // Read here rather than folded into `getRentalFit`'s row, because the
    // staffer's name comes from a join this page is the only caller of.
    fitConfirmationForDiver(db, row.shopId, row.personId),
    // Whether an ask to move stands (H-20261014-ask-to-move), read here with the rest rather
    // than after the cancel check it is used behind: that was two round trips
    // more for every seat past the free window. A seat that cannot be
    // released, or whose identity is held, never shows it.
    row.status === "booked" &&
    !row.checkedIn &&
    !hasSailed(row.tripStartsAt, now) &&
    row.identityUnconfirmedAt === null
      ? getPendingMoveAsk(db, row.shopId, bookingId, row.tripId)
      : null,
    // The eLearning code the shop handed this student, shown with the course
    // materials (ADR 20261120-course-elearning-codes): this one seat, in the same wave.
    row.tripCourseId !== null
      ? courseCodesByBooking(db, { shopId: row.shopId, bookingIds: [bookingId] }).then(
          (codes) => codes.get(bookingId) ?? null,
        )
      : null,
  ]);
  if (!trip) return null;
  // How many days a course session meets on, for its own day plan
  // (`SessionDayPlan`); a charter says no plan day. Every
  // departure's days, so a multi-day run lists its days and hours.
  const meetingDays = (row.meetingDayRows ?? []).map((day) => ({
    startsAt: new Date(day.startsAt),
    endsAt: new Date(day.endsAt),
  }));
  return {
    row,
    trip,
    refresherCourseOffered,
    introCourse,
    reEntryOffersOpen,
    rentalFit,
    helpRequest,
    payment,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    materialsDoneElsewhere,
    pendingMoveAsk,
    elearningCode,
    // Nothing is read off a held seat's matched person, so a held seat holds none.
    holdsCertification: row.identityUnconfirmedAt === null && row.holdsAnyCertification,
    meetingDayCount: row.tripCourseId !== null ? meetingDays.length : 0,
    meetingDays,
  };
}
