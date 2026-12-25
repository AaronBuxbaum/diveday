import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  acknowledgeReturningDiverReceipt,
  issueBookingCapability,
  issueReturningDiverReceipt,
  liveBookingLink,
  readReturningDiverReceipt,
  revokeReturningDiverReceipt,
} from "@/db/bookings/booking-capabilities";
import {
  issueBookingCapabilities,
  mintBookingCapabilities,
} from "@/db/bookings/booking-capability-batch";
import {
  consumeBookingCapability,
  lockBookingCapabilityForToken,
  realignTripLinkExpiry,
  revokeBookingCapabilities,
  revokeBookingLinksSentToPerson,
} from "@/db/bookings/booking-capability-lifecycle";
import { hasLiveDeliveredReadinessLink } from "@/db/bookings/booking-capability-stale";
import { tripAdmissionFor } from "@/db/bookings/bookings/course-seats";
import {
  getBookingPickupTime,
  setBookingDietaryNote,
  setBookingDiveIntent,
  setBookingHotelPickup,
  setBookingLastDived,
  setBookingPickupDetails,
  setBookingReEntryAsk,
} from "@/db/bookings/bookings/diver-details";
import {
  confirmBookingIdentity,
  sameNameHeldSeats,
  splitBookingIdentity,
} from "@/db/bookings/bookings/identity";
import { settleConfirmedPackageCoverage } from "@/db/bookings/bookings/packages";
import {
  completeDateRequestOfferParty,
  dateRequestOfferBookingFor,
  dateRequestPartyOnDeparture,
  lockDateRequestOffer,
  moveDateRequestOfferBooking,
  recordDateRequestOfferBooking,
} from "@/db/bookings/date-request-offer-bookings";
import { specialtiesForFit } from "@/db/bookings/interest-anytime";
import {
  countWaitingDateInterests,
  listClosedDateInterests,
  listDateInterestsInReach,
  listDeparturesOnDates,
  listOpenDateInterestsForDates,
} from "@/db/bookings/interest-dates";
import { deliverSeatOffer, offerDepartureToDiver, offerSeats } from "@/db/bookings/interest-offers";
import {
  associateDateRequestOfferBooking,
  dateInterestsAskForCharter,
  ensureDepartureInterest,
  getDepartureInterestForTrip,
  listDepartureInterests,
  setDateInterestOutcome,
} from "@/db/bookings/interests";
import { enrollmentMinorDeclaredSeats, peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { AppDb } from "@/db/client";
import { grantPackageEntitlements } from "@/db/money/dive-packages";
import { dateRequestOfferBookings, orders, tripRequirements } from "@/db/schema";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  insertBooking,
  insertCard,
  insertCourse,
  insertInterest,
  insertPerson,
  insertTrip,
} from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const DAY_MS = 86_400_000;
const soon = (days: number) => new Date(nowDate().getTime() + days * DAY_MS);

async function insertSeatedDiver(db: AppDb, a: ShopA, tripId: string) {
  const person = await insertPerson(db, a.shopId, { email: `${randomUUID()}@example.com` });
  const booking = await insertBooking(db, { shopId: a.shopId, tripId, personId: person.id });
  return { person, booking };
}

const capabilityScene = scene(
  async (db, a) => {
    const trip = await insertTrip(db, a.shopId);
    const { person, booking } = await insertSeatedDiver(db, a, trip.id);
    const seat = { shopId: a.shopId, bookingId: booking.id, purpose: "readiness" as const };
    const delivered = await issueBookingCapability(db, { ...seat, delivered: true });
    const redirect = await issueBookingCapability(db, seat);
    if (!delivered || !redirect) throw new Error("no booking links");
    const deviceToken = "d".repeat(48);
    const receipt = await issueReturningDiverReceipt(db, {
      shopId: a.shopId,
      bookingId: booking.id,
      expectedPersonId: person.id,
      expectedTripId: trip.id,
      redirectReadinessToken: redirect.token,
      deviceToken,
      deviceGeneration: null,
    });
    if (!receipt) throw new Error("no returning diver receipt");
    const later = await insertSeatedDiver(db, a, trip.id);
    const laterLink = await issueBookingCapability(db, { ...seat, bookingId: later.booking.id });
    if (!laterLink) throw new Error("no second booking link");
    return {
      later,
      laterRedirect: laterLink.token,
      trip,
      person,
      booking,
      deviceToken,
      nextDeviceGeneration: randomUUID(),
      receiptId: receipt.receiptId,
      delivered: delivered.token,
      redirect: redirect.token,
    };
  },
  ({ shopId }, arranged) => {
    const { trip, person, booking, deviceToken, receiptId } = arranged;
    const seat = { shopId, bookingId: booking.id, purpose: "readiness" as const };
    const device = { deviceToken, deviceGeneration: null, expectedShopId: shopId };
    return [
      call(issueReturningDiverReceipt, {
        shopId,
        bookingId: arranged.later.booking.id,
        expectedPersonId: arranged.later.person.id,
        expectedTripId: trip.id,
        redirectReadinessToken: arranged.laterRedirect,
        deviceToken: "e".repeat(48),
        deviceGeneration: null,
      }),
      call(readReturningDiverReceipt, device),
      call(acknowledgeReturningDiverReceipt, { ...device, expectedReceiptId: receiptId }),
      call(revokeReturningDiverReceipt, {
        deviceToken,
        expectedShopId: shopId,
        previousDeviceGeneration: null,
        nextDeviceGeneration: arranged.nextDeviceGeneration,
      }),
      call(issueBookingCapability, seat),
      call(issueBookingCapabilities, { shopId, bookingIds: [booking.id], purpose: "readiness" }),
      call(mintBookingCapabilities, {
        shopId,
        seats: [{ bookingId: booking.id, tripEndsAt: trip.endsAt }],
        purpose: "readiness",
        now: nowDate(),
      }),
      call(liveBookingLink, { ...seat, delivered: true }),
      call(hasLiveDeliveredReadinessLink, { shopId, bookingId: booking.id }),
      call(consumeBookingCapability, { shopId, token: arranged.delivered, purpose: "readiness" }),
      call(lockBookingCapabilityForToken, {
        shopId,
        bookingId: booking.id,
        token: arranged.delivered,
        purposes: ["readiness"],
      }),
      call(realignTripLinkExpiry, { shopId, tripId: trip.id, endsAt: soon(40) }),
      call(revokeBookingCapabilities, { shopId, bookingId: booking.id }),
      call(revokeBookingLinksSentToPerson, { shopId, personId: person.id }),
    ];
  },
);

const seatDetailScene = scene(
  async (db, a) => {
    const trip = await insertTrip(db, a.shopId, { lunchAboard: true });
    const { booking } = await insertSeatedDiver(db, a, trip.id);
    const collected = await insertPerson(db, a.shopId);
    const pickup = await insertBooking(db, {
      shopId: a.shopId,
      tripId: trip.id,
      personId: collected.id,
      pickupTime: "07:30",
    });
    await db.insert(tripRequirements).values({
      shopId: a.shopId,
      tripId: trip.id,
      minimumCertificationLevel: "rescue",
      minimumCertificationIsDefault: false,
    });
    await insertCard(db, {
      shopId: a.shopId,
      personId: booking.personId,
      kind: "specialty",
      specialty: "deep",
    });
    await insertCard(db, {
      shopId: a.shopId,
      personId: booking.personId,
      status: "verified",
      reviewedAt: a.now,
      reviewedByPersonId: a.staffId,
    });
    return { trip, booking, pickup };
  },
  ({ shopId }, { trip, booking, pickup }) => {
    const seat = { shopId, bookingId: booking.id };
    return [
      call(setBookingDiveIntent, { ...seat, intent: "a_wreck" }),
      call(setBookingReEntryAsk, { ...seat, ask: "deck_word" }),
      call(setBookingLastDived, { ...seat, band: "within_a_year" }),
      call(setBookingDietaryNote, { ...seat, note: "Swept" }),
      call(setBookingHotelPickup, { ...seat, hotelPickupLocation: "Swept lobby" }),
      call(setBookingPickupDetails, { ...seat, pickupTime: "08:00" }),
      call(getBookingPickupTime, shopId, pickup.id),
      call(tripAdmissionFor, {
        shopId,
        trip: { id: trip.id, courseId: null, startsAt: trip.startsAt },
        person: { id: booking.personId },
        identityUnconfirmed: false,
      }),
      call(specialtiesForFit, shopId, [booking.personId], { requiredSpecialties: ["deep"] }),
    ];
  },
);

const heldSeatScene = scene(
  async (db, a) => {
    const person = await insertPerson(db, a.shopId);
    const [lead, sibling] = await Promise.all(
      [7, 9].map(async (days) => {
        const trip = await insertTrip(db, a.shopId, { startsAt: soon(days) });
        return insertBooking(db, {
          shopId: a.shopId,
          tripId: trip.id,
          personId: person.id,
          identityUnconfirmedAt: a.now,
          identityBookedAs: "Sam Reef",
        });
      }),
    );
    if (!lead || !sibling) throw new Error("no held seats");
    return lead;
  },
  ({ shopId, staffId }, lead) => [
    call(sameNameHeldSeats, shopId, [
      {
        bookingId: lead.id,
        personId: lead.personId,
        tripId: lead.tripId,
        bookedAs: "Sam Reef",
      },
    ]),
    call(confirmBookingIdentity, { shopId, bookingId: lead.id, actorPersonId: staffId }),
    call(splitBookingIdentity, {
      shopId,
      bookingId: lead.id,
      actorPersonId: staffId,
      fullName: "Swept Split",
      adultAttested: true,
    }),
  ],
);

const coverageScene = scene(
  async (db, a) => {
    const trip = await insertTrip(db, a.shopId);
    const { booking } = await insertSeatedDiver(db, a, trip.id);
    const [paid] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.shopId, a.shopId), eq(orders.status, "paid")))
      .orderBy(orders.createdAt, orders.id)
      .limit(1);
    if (!paid) throw new Error("no paid order");
    await grantPackageEntitlements(db, {
      shopId: a.shopId,
      packageId: a.packageId,
      personId: booking.personId,
      orderId: paid.id,
      diveCount: 4,
      validUntil: null,
    });
    return booking;
  },
  ({ shopId }, booking) => [
    call(settleConfirmedPackageCoverage, {
      shopId,
      bookingId: booking.id,
      personId: booking.personId,
    }),
  ],
);

const dateRequestScene = scene(
  async (db, a) => {
    const course = await insertCourse(db, { shopId: a.shopId });
    const trip = await insertTrip(db, a.shopId);
    const otherTrip = await insertTrip(db, a.shopId, { startsAt: soon(9) });
    const date = calendarDateInTimezone(trip.startsAt, a.shop.timezone);
    const asked = {
      shopId: a.shopId,
      scope: "date" as const,
      name: "Swept asker",
      email: "asker@example.com",
      preferredDate: date,
      courseId: course.id,
    };
    const request = await insertInterest(db, { ...asked, charter: true });
    await insertInterest(db, { ...asked, closedAt: a.now, closedAs: "booked" });
    const { person, booking } = await insertSeatedDiver(db, a, trip.id);
    const second = await insertSeatedDiver(db, a, trip.id);
    const offered = {
      shopId: a.shopId,
      scope: "departure" as const,
      askedBy: "diver" as const,
      parentInterestId: request.id,
      partySize: 2,
      offeredAt: a.now,
    };
    const offer = await insertInterest(db, { ...offered, tripId: trip.id, personId: person.id });
    const otherOffer = await insertInterest(db, {
      ...offered,
      tripId: otherTrip.id,
      personId: person.id,
    });
    await db
      .insert(dateRequestOfferBookings)
      .values({ shopId: a.shopId, interestId: offer.id, bookingId: booking.id });
    const waiting = await insertPerson(db, a.shopId, { email: "waiting@example.com" });
    const waitingOffer = await insertInterest(db, {
      shopId: a.shopId,
      scope: "departure",
      askedBy: "diver",
      tripId: trip.id,
      personId: waiting.id,
      partySize: 1,
    });
    return {
      waiting,
      waitingOffer,
      date,
      trip,
      request,
      offer,
      otherOffer,
      person,
      booking,
      second: second.booking,
    };
  },
  ({ shopId, staffId, shop }, arranged, a) => {
    const { date, trip, request, offer, otherOffer, booking, second } = arranged;
    const onTrip = { shopId, tripId: trip.id, requestId: request.id };
    return [
      call(countWaitingDateInterests, shopId),
      call(listOpenDateInterestsForDates, shopId, [date]),
      call(listClosedDateInterests, shopId),
      call(listDateInterestsInReach, shopId, { tripId: trip.id }),
      call(listDeparturesOnDates, shopId, [date], a.shop.timezone),
      call(listDepartureInterests, shopId, trip.id),
      call(getDepartureInterestForTrip, { shopId, tripId: trip.id, interestId: offer.id }),
      call(ensureDepartureInterest, {
        shopId,
        tripId: trip.id,
        personId: arranged.waiting.id,
        createdByPersonId: staffId,
      }),
      call(dateInterestsAskForCharter, shopId, [request.id]),
      call(setDateInterestOutcome, {
        shopId,
        interestId: request.id,
        outcome: "done",
        now: a.now,
      }),
      call(dateRequestOfferBookingFor, { shopId, bookingId: booking.id }),
      call(dateRequestPartyOnDeparture, onTrip),
      call(lockDateRequestOffer, onTrip),
      call(associateDateRequestOfferBooking, { ...onTrip, bookingId: second.id }),
      call(recordDateRequestOfferBooking, {
        shopId,
        offerId: offer.id,
        bookingId: second.id,
        partySize: 2,
      }),
      call(completeDateRequestOfferParty, {
        shopId,
        requestId: request.id,
        offerId: offer.id,
        partySize: 1,
        now: a.now,
      }),
      call(moveDateRequestOfferBooking, {
        shopId,
        bookingId: booking.id,
        fromOfferId: offer.id,
        toOfferId: otherOffer.id,
      }),
      call(deliverSeatOffer, {
        shopId,
        shopSlug: shop.slug,
        tripId: trip.id,
        interestId: offer.id,
      }),
      call(offerSeats, {
        shopId,
        shopSlug: shop.slug,
        tripId: trip.id,
        interestIds: [arranged.waitingOffer.id],
      }),
    ];
  },
);

const offerToDiverScene = scene(
  async (db, a) => {
    const trip = await insertTrip(db, a.shopId);
    const person = await insertPerson(db, a.shopId, { email: "offered@example.com" });
    return { tripId: trip.id, personId: person.id };
  },
  ({ shopId, staffId, shop }, { tripId, personId }) => [
    call(offerDepartureToDiver, {
      shopId,
      shopSlug: shop.slug,
      tripId,
      personId,
      createdByPersonId: staffId,
    }),
  ],
);

const minorScene = scene(
  async (db, a) => {
    const course = await insertCourse(db, { shopId: a.shopId });
    const session = await insertTrip(db, a.shopId, { courseId: course.id });
    const charter = await insertTrip(db, a.shopId, { startsAt: soon(6) });
    const person = await insertPerson(db, a.shopId);
    const enrollment = await insertBooking(db, {
      shopId: a.shopId,
      tripId: session.id,
      personId: person.id,
      minorDeclaredAt: a.now,
    });
    const marked = await insertBooking(db, {
      shopId: a.shopId,
      tripId: charter.id,
      personId: person.id,
      trainingEnrollmentBookingId: enrollment.id,
      trainingMarkedAt: a.now,
      trainingMarkedByPersonId: a.staffId,
    });
    return { marked, enrollment, charter };
  },
  ({ shopId }, { marked, enrollment, charter }) => [
    call(enrollmentMinorDeclaredSeats, shopId, [
      {
        bookingId: marked.id,
        personId: marked.personId,
        participantType: "diver",
        trainingEnrollmentBookingId: enrollment.id,
        tripCourseId: null,
        tripStartsAt: charter.startsAt,
      },
    ]),
    call(peopleMinorDeclared, { shopId, personIds: [marked.personId], now: nowDate() }),
  ],
);

export const BOOKINGS_SCENES: readonly Scene[] = [
  capabilityScene,
  seatDetailScene,
  heldSeatScene,
  coverageScene,
  dateRequestScene,
  offerToDiverScene,
  minorScene,
];
