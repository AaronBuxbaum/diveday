import type { BookingReadinessDetail } from "@/db/boarding/readiness";
import type { DiverRentalFit, RentalFitItem } from "@/db/gear/rental-fit";
import type { PendingMoveAsk } from "@/db/messages/inbound-messages";
import type { getBookingPayment } from "@/db/money/payments";
import type { HelpRequest } from "@/features/messages/help-requests";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import type { DiveRecencyBand } from "@/lib/certifications/dive-recency";
import type { OfferableWelcomeCue, WelcomeHello } from "@/lib/day/welcome-cue";
import type { RentableItemKind, RentalPricing } from "@/lib/gear/rentals";
import type { DeskPayment } from "@/lib/money/desk-payment";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";
import type { CourseLearningMaterial, CourseScheduleDay } from "@/lib/training/courses";
import type { ReEntryAsk } from "@/lib/training/re-entry";
import type { DiveIntent } from "@/lib/trips/dive-intent";

export type ReadyPageFacts = {
  shop: {
    id: string;
    slug: string;
    defaultLocale: string;
    currency: string;
    contactEmail: string | null;
    contactPhone: string | null;
    /** Rendered only when something real is on file, never a guessed or partial address. */
    address: {
      street: string | null;
      locality: string | null;
      region: string | null;
      postalCode: string | null;
      country: string | null;
    };
    rentalItems: string[];
    rentalPricing: RentalPricing;
    dockCallMinutes: number;
    walletPassesEnabled: boolean;
    deskPayment: DeskPayment | null;
  };
  trip: {
    id: string;
    plannedDives: number;
    meetingPointLabel: string | null;
    meetingPointAddress: string | null;
    arrivalLandmark: string | null;
    arrivalParkingNote: string | null;
    arrivalTransitNote: string | null;
    arrivalLookFor: string | null;
    arrivalFirstInteraction: string | null;
    /** Only what the gear step needs. Null on an ordinary charter. */
    course: {
      nitroxCompatible: boolean;
      includedRentalKinds: RentableItemKind[];
      includedPersonalGear: CoursePersonalGear[];
      scheduleDays: CourseScheduleDay[];
    } | null;
    /** `seatListPriceCents`: the fare for its participant type, or null on an unpriced trip. */
    seatPriceCents: number | null;
  };
  detail: Pick<BookingReadinessDetail, "shop" | "trip">;
};

export type SeatFacts = ReadyPageFacts & {
  /**
   * `trips.status`, not the booking's: a blow-out leaves every seat `booked`, so the seat's `kind` alone
   * would tell a stranded diver to pack.
   */
  departureCancelled: boolean;
  /** ADR 20261007-participant-types: a snorkeler or rider is not asked a diver's questions. */
  participantType: ParticipantType;
  /** Gates nothing (ADR 20260821-currency-is-what-catches-people). */
  lastDivedBand: DiveRecencyBand | null;
  /** Gates nothing (ADR 20260904-reef-all-the-way-down). */
  diveIntent: DiveIntent | null;
  /** Asked only of an `easing_back` diver; gates nothing. */
  reEntryAsk: ReEntryAsk | null;
  reEntryOffersOpen: boolean;
  /** Easing back, far enough out (`reEntryWindowOpen`), and for the third offer a published refresher course. */
  refresherCourseOffered: boolean;
  offersHotelPickup: boolean;
  hotelPickupLocation: string | null;
  lunchAboard: boolean;
  dietaryNote: string | null;
  helpRequest: HelpRequest | null;
};

export type SeatOwnerFacts = {
  personId: string;
  /** Projected: staff-only fit columns never reach the diver's browser. */
  rentalFit: DiverRentalFit | null;
  /** A first trip with the shop or a long-gap return, whether or not they said yes; null asks nothing. */
  welcomeOffer: OfferableWelcomeCue | null;
  welcomeShared: boolean;
  welcomeHello: WelcomeHello | null;
};

export type ThreadFacts = SeatFacts & {
  /** On a course session only (0 elsewhere). */
  meetingDayCount: number;
  meetingDays: { startsAt: Date; endsAt: Date }[];
  pickupTime: string | null;
  courseSession: boolean;
  courseStarted: boolean;
  /** Through `readLearningMaterials`, so only `https:` links reach the page. */
  learningMaterials: CourseLearningMaterial[];
  elearningCode: string | null;
  elearningSold: boolean;
  /** On this departure or another of the same course. */
  courseMaterialsDone: boolean;
  /** Read only to tell whether the shop held this diver's fit before the booking existed (`carriedFacts`). */
  bookingCreatedAt: Date;
  /** `open` is `canSayRunningLate` now; `saidAt` is when the diver said it, on a seat still to arrive. */
  runningLate: { open: boolean; saidAt: Date | null };
  payment: Awaited<ReturnType<typeof getBookingPayment>>;
  paymentSettled: boolean;
  paymentsAtShop: boolean;
  depositBalanceCents: number | null;
  groupHoldUntil: Date | null;
  payByDeadline: Date | null;
  /** Mirrors `selfCancelBooking`'s pre-checks exactly, so the page never draws a control that is refused. */
  canCancelBooking: boolean;
  /** A preview mirroring `refundBookingOnCancellation`. Never trust it for the refund: cancel re-derives it. */
  cancelPreview: "refund" | "forfeit" | "no_policy" | "unpaid";
};

export type CancelledReadyPage = ReadyPageFacts & { kind: "cancelled" };

/** Before the day is over: only that the shop released it, with no category or day-of controls. */
export type ReleasedReadyPage = SeatFacts & { kind: "released"; diver: SeatOwnerFacts | null };

/**
 * Staff have not confirmed this seat's diver (`identity_unconfirmed_at`): the link may be in someone
 * else's hands, so nothing read off that record comes back and the actions refuse to write onto it.
 */
export type HeldReadyPage = ThreadFacts & { kind: "held" };

export type LiveReadyPage = ThreadFacts & {
  kind: "live";
  detail: Pick<
    BookingReadinessDetail,
    | "shop"
    | "trip"
    | "requirement"
    | "siteRequirement"
    | "statedFree"
    | "trainingNoCardAsked"
    | "readiness"
  >;
  diver: SeatOwnerFacts & {
    email: string | null;
    /**
     * A two-field projection, never the `people` row, so a new column never reaches a bearer-token page
     * (ADR 20260904-reef-all-the-way-down).
     */
    emergencyContact: { name: string | null; phone: string | null };
    /** Null unless the name, item and time are all on file. */
    fitConfirmation: { staffFullName: string; item: RentalFitItem; confirmedAt: Date } | null;
    nitroxCardVerified: boolean;
    /** Only decides whether the fit form asks for a card; never a fill or boarding gate. */
    nitroxCardOnFile: boolean;
    /** Decides only the logbook suggestion; never a gate. */
    holdsCertification: boolean;
    /** Present only when the level gate is unmet by "I'm not certified yet"; the intro course or null. */
    certificationNotYet: { introCourse: { title: string; href: string } | null } | null;
  };
  wantsNitrox: boolean;
  carriedFactsConfirmedAt: Date | null;
  helpRequestsOn: boolean;
  /** On a course session, or a training dive for a course seat whose forms are signed on the enrollment. */
  asksCourseForms: boolean;
  canPay: boolean;
  payableBalanceCents: number | null;
  /** Priced, unpaid and uncollectable here: owed at the shop, the party's unclaimed seats included. */
  owesAtShop: boolean;
  /**
   * The same moment a seat may be released, never on a party member's seat; capacity is
   * `addPartySeat`'s own.
   */
  canAddSeat: boolean;
  /** A fact about the lead and the shop; which seats are owed is `PartySeatClaim.payable`. */
  canPayPartySeats: boolean;
  /**
   * Open while a paid, releasable own seat could ask; a receipt while one stands
   * (H-20261014-ask-to-move). The move itself is staff's.
   */
  moveAsk: "open" | PendingMoveAsk | null;
};

export type ReadyThreadData = HeldReadyPage | LiveReadyPage;

export type ReadySeatData = ReleasedReadyPage | ReadyThreadData;

/**
 * Everything the `/ready` page needs, from the same queries the staff surfaces use, so it can never
 * disagree with them. Readiness itself comes from the fail-closed engine.
 */
export type ReadyPageData = CancelledReadyPage | ReadySeatData;

export function seatOwnerFacts(data: ReadySeatData): SeatOwnerFacts | null {
  return data.kind === "held" ? null : data.diver;
}
