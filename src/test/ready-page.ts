import type { BookingReadinessDetail } from "@/db/boarding/readiness";
import type { TripRequirement } from "@/db/schema";
import type { ReadyPageData } from "@/features/boarding/ready";
import type { PartySeatClaim } from "@/features/bookings/seat-claims/store";
import { unavailableReadiness } from "@/lib/boarding/readiness";
import { aTripRequirement } from "@/test/trip-requirement";

const MADE_AT = new Date("2026-06-01T12:00:00Z");
const STARTS_AT = new Date("2026-08-12T12:00:00Z");
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

export type ReadyDetailOverrides = Omit<
  Partial<BookingReadinessDetail>,
  "shop" | "trip" | "person" | "requirement"
> & {
  shop?: Partial<BookingReadinessDetail["shop"]>;
  trip?: Partial<BookingReadinessDetail["trip"]>;
  person?: Partial<BookingReadinessDetail["person"]>;
  requirement?: TripRequirement;
};

export function aReadyDetail(overrides: ReadyDetailOverrides = {}): BookingReadinessDetail {
  const { shop, trip, person, requirement, ...rest } = overrides;
  const startsAt = trip?.startsAt ?? STARTS_AT;
  return {
    shop: { name: "Reef Divers", timezone: "America/New_York", ...shop },
    trip: {
      id: "trip-1",
      title: "Two-Tank Reef",
      startsAt,
      endsAt: new Date(startsAt.getTime() + FOUR_HOURS_MS),
      ...trip,
    },
    person: { fullName: "Priya Sharma", ...person },
    requirement: requirement ?? aTripRequirement(),
    siteRequirement: null,
    statedFree: false,
    trainingNoCardAsked: false,
    readiness: unavailableReadiness(),
    cancelled: false,
    ...rest,
  };
}

export type ReadyPageDataOverrides = Omit<
  Partial<ReadyPageData>,
  "detail" | "shop" | "trip" | "person"
> & {
  detail?: ReadyDetailOverrides;
  shop?: Partial<ReadyPageData["shop"]>;
  trip?: Partial<ReadyPageData["trip"]>;
  person?: Partial<ReadyPageData["person"]>;
};

export function aReadyPageData(overrides: ReadyPageDataOverrides = {}): ReadyPageData {
  const { detail, shop, trip, person, ...rest } = overrides;
  return {
    paymentSettled: false,
    groupHoldUntil: null,
    detail: aReadyDetail(detail),
    shop: {
      id: "shop-1",
      slug: "reef-divers",
      defaultLocale: "en-US",
      currency: "usd",
      contactEmail: null,
      contactPhone: null,
      address: { street: null, locality: null, region: null, postalCode: null, country: null },
      rentalItems: [],
      rentalPricing: { setCents: null, perItemCents: {}, nitroxCents: null },
      dockCallMinutes: 30,
      walletPassesEnabled: true,
      deskPayment: null,
      ...shop,
    },
    trip: {
      id: "trip-1",
      plannedDives: 2,
      meetingPointLabel: null,
      meetingPointAddress: null,
      arrivalLandmark: null,
      arrivalParkingNote: null,
      arrivalTransitNote: null,
      arrivalLookFor: null,
      arrivalFirstInteraction: null,
      course: null,
      seatPriceCents: null,
      ...trip,
    },
    person: { id: "person-1", email: null, locale: null, ...person },
    emergencyContact: { name: null, phone: null },
    identityHeld: false,
    greetingName: "Priya",
    bookingCreatedAt: MADE_AT,
    carriedFactsConfirmedAt: null,
    fitConfirmation: null,
    wantsNitrox: false,
    lastDivedBand: null,
    diveIntent: null,
    reEntryAsk: null,
    refresherCourseOffered: false,
    certificationNotYet: null,
    reEntryOffersOpen: false,
    nitroxCardVerified: false,
    nitroxCardOnFile: false,
    holdsCertification: false,
    meetingDayCount: 0,
    meetingDays: [],
    rentalFit: null,
    helpRequest: null,
    helpRequestsOn: true,
    canPay: false,
    paymentsAtShop: false,
    offersHotelPickup: false,
    lunchAboard: false,
    dietaryNote: null,
    owesAtShop: false,
    participantType: "diver",
    asksCourseForms: false,
    cancelPreview: "unpaid",
    hotelPickupLocation: null,
    pickupTime: null,
    canCancelBooking: false,
    turnedAway: false,
    seatReleased: false,
    canAddSeat: false,
    canPayPartySeats: false,
    payment: null,
    depositBalanceCents: null,
    payableBalanceCents: null,
    runningLate: { open: false, saidAt: null },
    moveAsk: null,
    departureCancelled: false,
    welcomeOffer: null,
    welcomeShared: false,
    welcomeHello: null,
    learningMaterials: [],
    elearningCode: null,
    elearningSold: false,
    courseMaterialsDone: false,
    courseSession: false,
    courseStarted: false,
    ...rest,
  };
}

export function aPartySeatClaim(overrides: Partial<PartySeatClaim> = {}): PartySeatClaim {
  return {
    paymentStatus: null,
    seatPriceCents: null,
    groupHoldUntil: null,
    groupHoldExpired: false,
    bookingId: "booking-2",
    differentDeparture: false,
    seatHeld: true,
    seatName: "Sam",
    claimed: false,
    waiverSigned: false,
    participantType: "diver",
    signForMinor: false,
    minorNote: null,
    cancelsWithLead: false,
    claim: null,
    payable: false,
    payableBalance: false,
    ...overrides,
  };
}
