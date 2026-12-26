import type {
  CancelledReadyPage,
  HeldReadyPage,
  LiveReadyPage,
  ReadyPageData,
  ReleasedReadyPage,
} from "@/features/boarding/ready-page";
import type { PartySeatClaim } from "@/features/bookings/seat-claims/store";
import { unavailableReadiness } from "@/lib/boarding/readiness";
import { aTripRequirement } from "@/test/trip-requirement";

const MADE_AT = new Date("2026-06-01T12:00:00Z");
const STARTS_AT = new Date("2026-08-12T12:00:00Z");
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

type NestedOverrides<Page extends ReadyPageData, Nested extends keyof Page> = Partial<
  Omit<Page, Nested | "kind">
> & { [Part in Nested]?: Partial<Page[Part]> };

type DetailOverrides = {
  shop?: Partial<CancelledReadyPage["detail"]["shop"]>;
  trip?: Partial<CancelledReadyPage["detail"]["trip"]>;
};

function detailFacts({ shop, trip }: DetailOverrides = {}): CancelledReadyPage["detail"] {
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
  };
}

type FactOverrides = {
  shop?: Partial<CancelledReadyPage["shop"]>;
  trip?: Partial<CancelledReadyPage["trip"]>;
};

function pageFacts({ shop, trip }: FactOverrides): Pick<CancelledReadyPage, "shop" | "trip"> {
  return {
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
  };
}

const SEAT_ANSWERS = {
  departureCancelled: false,
  participantType: "diver",
  lastDivedBand: null,
  diveIntent: null,
  reEntryAsk: null,
  reEntryOffersOpen: false,
  refresherCourseOffered: false,
  offersHotelPickup: false,
  hotelPickupLocation: null,
  lunchAboard: false,
  dietaryNote: null,
  helpRequest: null,
} satisfies Omit<ReleasedReadyPage, "kind" | "shop" | "trip" | "detail" | "diver">;

const THREAD_FACTS = {
  ...SEAT_ANSWERS,
  meetingDayCount: 0,
  meetingDays: [],
  pickupTime: null,
  courseSession: false,
  courseStarted: false,
  learningMaterials: [],
  elearningCode: null,
  elearningSold: false,
  courseMaterialsDone: false,
  bookingCreatedAt: MADE_AT,
  runningLate: { open: false, saidAt: null },
  payment: null,
  paymentSettled: false,
  paymentsAtShop: false,
  depositBalanceCents: null,
  groupHoldUntil: null,
  payByDeadline: null,
  canCancelBooking: false,
  cancelPreview: "unpaid",
} satisfies Omit<HeldReadyPage, "kind" | "shop" | "trip" | "detail">;

const NOTHING_ON_FILE = {
  personId: "person-1",
  rentalFit: null,
  welcomeOffer: null,
  welcomeShared: false,
  welcomeHello: null,
} satisfies ReleasedReadyPage["diver"];

export type LiveReadyPageOverrides = Omit<
  NestedOverrides<LiveReadyPage, "shop" | "trip" | "diver">,
  "detail"
> & { detail?: DetailOverrides & Partial<Omit<LiveReadyPage["detail"], "shop" | "trip">> };

export function aLiveReadyPage(overrides: LiveReadyPageOverrides = {}): LiveReadyPage {
  const { detail: { shop, trip, ...gates } = {}, diver, ...rest } = overrides;
  return {
    kind: "live",
    ...THREAD_FACTS,
    wantsNitrox: false,
    carriedFactsConfirmedAt: null,
    helpRequestsOn: true,
    asksCourseForms: false,
    canPay: false,
    payableBalanceCents: null,
    owesAtShop: false,
    canAddSeat: false,
    canPayPartySeats: false,
    moveAsk: null,
    ...rest,
    ...pageFacts(overrides),
    detail: {
      ...detailFacts({ shop, trip }),
      requirement: aTripRequirement(),
      siteRequirement: null,
      statedFree: false,
      trainingNoCardAsked: false,
      readiness: unavailableReadiness(),
      ...gates,
    },
    diver: {
      ...NOTHING_ON_FILE,
      email: null,
      emergencyContact: { name: null, phone: null },
      fitConfirmation: null,
      nitroxCardVerified: false,
      nitroxCardOnFile: false,
      holdsCertification: false,
      certificationNotYet: null,
      ...diver,
    },
  };
}

type SeatOverrides<Page extends ReadyPageData> = Omit<
  NestedOverrides<Page, "shop" | "trip">,
  "detail"
> & { detail?: DetailOverrides };

export function aHeldReadyPage(overrides: SeatOverrides<HeldReadyPage> = {}): HeldReadyPage {
  return {
    kind: "held",
    ...THREAD_FACTS,
    ...overrides,
    ...pageFacts(overrides),
    detail: detailFacts(overrides.detail),
  };
}

export function aReleasedReadyPage(
  overrides: SeatOverrides<ReleasedReadyPage> = {},
): ReleasedReadyPage {
  return {
    kind: "released",
    ...SEAT_ANSWERS,
    diver: NOTHING_ON_FILE,
    ...overrides,
    ...pageFacts(overrides),
    detail: detailFacts(overrides.detail),
  };
}

export function aCancelledReadyPage(
  overrides: SeatOverrides<CancelledReadyPage> = {},
): CancelledReadyPage {
  return { kind: "cancelled", ...pageFacts(overrides), detail: detailFacts(overrides.detail) };
}

export function liveSeat(data: ReadyPageData | null): LiveReadyPage {
  if (data?.kind !== "live") throw new Error(`expected a live seat, read ${data?.kind ?? "none"}`);
  return data;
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
