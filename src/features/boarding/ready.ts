import { and, eq, isNull } from "drizzle-orm";
import { heldAtTheDoor } from "@/db/boarding/aboard-at-sea";
import { type BookingReadinessDetail, getBookingReadinessDetail } from "@/db/boarding/readiness";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { AppDb } from "@/db/client";
import { diveDayCountForSeat } from "@/db/day/welcome-cues";
import { type DiverRentalFit, type RentalFitItem, toDiverRentalFit } from "@/db/gear/rental-fit";
import type { PendingMoveAsk } from "@/db/messages/inbound-messages";
import type { getBookingPayment } from "@/db/money/payments";
import { canAcceptPayments } from "@/db/money/stripe-accounts";
import {
  bookings,
  cards,
  courses,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { listTripDives } from "@/db/trips/trips";
import { getCurrentWaiverGeneration, listSignedWaiversByPerson } from "@/db/waivers/waivers";
import {
  type CarriedPreparation,
  carriedPreparation,
} from "@/features/boarding/carried-preparation";
import type { HelpRequest } from "@/features/messages/help-requests";
import { mayPayBalanceOnline } from "@/features/money/payable-balance";
import { siteSightings } from "@/features/sites/trip-sightings";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { canSayRunningLate, runningLateShown } from "@/lib/boarding/running-late";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import type { DiveRecencyBand } from "@/lib/certifications/dive-recency";
import {
  type OfferableWelcomeCue,
  offerableWelcomeCue,
  type WelcomeHello,
} from "@/lib/day/welcome-cue";
import type { RentableItemKind, RentalPricing } from "@/lib/gear/rentals";
import { publicAppUrl } from "@/lib/messages/notifications/index";
import { seatListPriceCents, withinCancellationWindow } from "@/lib/money/deposits";
import type { DeskPayment } from "@/lib/money/desk-payment";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { type DiveDayMilestone, diveDayMilestone } from "@/lib/people/visit-milestones";
import { publicCoursePath } from "@/lib/public-site/public-routes";
import { type TicketSighting, ticketSighting } from "@/lib/sites/sightings";
import { nowDate } from "@/lib/time/clock";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";
import {
  type CourseLearningMaterial,
  type CourseScheduleDay,
  courseDaysForMeetings,
  readLearningMaterials,
} from "@/lib/training/courses";
import type { ReEntryAsk } from "@/lib/training/re-entry";
import type { DiveIntent } from "@/lib/trips/dive-intent";
import { hasSailed } from "@/lib/trips/trips";
import { shopWaiverStanding } from "@/lib/waivers/waivers";
import { meetingDayRows, readyPageReads } from "./ready-page-reads";

/**
 * What `/ready` says in the first paint after a booking. Why at length:
 * `docs/engineering/code-notes/features-boarding-ready.md`, "meetingDayRows".
 */

export type BookedCard = {
  courseSession?: boolean;
  days?: { startsAt: Date; endsAt: Date; meetingPlace?: string }[];
  shop: {
    name: string;
    slug: string;
    timezone: string;
    defaultLocale: (typeof shops.$inferSelect)["defaultLocale"];
    dockCallMinutes: number;
    walletPassesEnabled: boolean;
  };
  trip: { id: string; title: string; startsAt: Date; endsAt: Date };
  greetingName: string;
  pickup: { time: string | null; location: string | null };
  bookingCancelled: boolean;
  departureCancelled: boolean;
  /** H-20261014-boat-count-milestones. */
  milestone: DiveDayMilestone | null;
  /** Either is null when the shop has nothing to show. */
  ticket: { photoUrl: string | null; sighting: TicketSighting | null };
};

export async function getBookedCard(
  db: AppDb,
  { shopId, bookingId }: { shopId: string; bookingId: string },
): Promise<BookedCard | null> {
  const [row] = await db
    .select({
      status: bookings.status,
      pickupTime: bookings.pickupTime,
      hotelPickupLocation: bookings.hotelPickupLocation,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
      personName: peopleWithRemoved.fullName,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      tripCourseId: tripsWithDeleted.courseId,
      courseScheduleDays: courses.scheduleDays,
      meetingDayRows,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      tripStatus: tripsWithDeleted.status,
      shopName: shops.name,
      slug: shops.slug,
      timezone: shops.timezone,
      defaultLocale: shops.defaultLocale,
      dockCallMinutes: shops.dockCallMinutes,
      walletPassesEnabled: shops.walletPassesEnabled,
      sightingsEnabled: shops.sightingsEnabled,
    })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(
      courses,
      and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, bookings.shopId)),
    )
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  // A seat the desk released gets no card.
  if (!row || row.status === "no_show") return null;
  const courseDays = courseDaysForMeetings(
    row.courseScheduleDays ?? [],
    row.meetingDayRows?.length ?? 0,
  );
  const identityHeld = row.identityUnconfirmedAt !== null;
  // A held seat is told no count.
  const [milestoneCount, ticket] = await Promise.all([
    identityHeld ? null : diveDayCountForSeat(db, shopId, bookingId),
    bookedTicket(db, shopId, row.tripId, row.sightingsEnabled),
  ]);
  const milestone = milestoneCount === null ? null : diveDayMilestone(milestoneCount);
  return {
    shop: {
      name: row.shopName,
      slug: row.slug,
      timezone: row.timezone,
      defaultLocale: row.defaultLocale,
      dockCallMinutes: row.dockCallMinutes,
      walletPassesEnabled: row.walletPassesEnabled,
    },
    trip: { id: row.tripId, title: row.tripTitle, startsAt: row.startsAt, endsAt: row.endsAt },
    courseSession: row.tripCourseId !== null,
    days: (row.meetingDayRows ?? []).map((day, index) => ({
      startsAt: new Date(day.startsAt),
      endsAt: new Date(day.endsAt),
      meetingPlace: courseDays[index]?.meetingPlace,
    })),
    greetingName: identityHeld ? row.identityBookedAs?.trim() || "" : row.personName,
    // A pickup already promised still happens after the shop stops offering them.
    pickup: { time: row.pickupTime, location: row.hotelPickupLocation },
    bookingCancelled: row.status === "cancelled",
    departureCancelled: row.tripStatus !== "scheduled",
    milestone,
    ticket,
  };
}

/** Only sightings the public pages already show, so a shop that switched them off is quoted nowhere. */
async function bookedTicket(
  db: AppDb,
  shopId: string,
  tripId: string,
  sightingsEnabled: boolean,
): Promise<BookedCard["ticket"]> {
  const dives = await listTripDives(db, shopId, tripId);
  const sites = dives.flatMap(({ diveSite }) => (diveSite ? [diveSite] : []));
  const photoUrl = sites.find((site) => site.imageUrls[0])?.imageUrls[0] ?? null;
  if (!sightingsEnabled || sites.length === 0) return { photoUrl, sighting: null };
  const now = nowDate();
  const seen = await siteSightings(
    db,
    shopId,
    sites.map((site) => site.id),
    now,
  );
  return { photoUrl, sighting: ticketSighting(sites, seen, now) };
}

/**
 * Everything the `/ready` page needs, from the same queries the staff surfaces use, so it can never
 * disagree with them. Readiness itself comes from the fail-closed engine.
 */
export type ReadyPageData = {
  paymentSettled?: boolean;
  groupHoldUntil?: Date | null;
  detail: BookingReadinessDetail;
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
  person: {
    id: string;
    email: string | null;
    /** First-hand only (ADR 20260731-per-person-notification-locale). */
    locale: string | null;
  };
  /**
   * A two-field projection, never the `people` row, so a new column never reaches a bearer-token page
   * (ADR 20260904-reef-all-the-way-down).
   */
  emergencyContact: { name: string | null; phone: string | null };
  /**
   * Staff have not confirmed this seat's diver (`identity_unconfirmed_at`): the link may be in someone
   * else's hands, so nothing read off that record comes back and the actions refuse to write onto it.
   */
  identityHeld: boolean;
  /**
   * While held, the name the seat was booked under: the matched name would tell the booker whose record
   * their email reached.
   */
  greetingName: string;
  /** Read only to tell whether the shop held this diver's fit before the booking existed (`carriedFacts`). */
  bookingCreatedAt: Date;
  carriedFactsConfirmedAt: Date | null;
  /** Null unless the name, item and time are all on file. */
  fitConfirmation: { staffFullName: string; item: RentalFitItem; confirmedAt: Date } | null;
  wantsNitrox: boolean;
  /** Gates nothing (ADR 20260821-currency-is-what-catches-people). */
  lastDivedBand: DiveRecencyBand | null;
  /** Gates nothing (ADR 20260904-reef-all-the-way-down). */
  diveIntent: DiveIntent | null;
  /** Asked only of an `easing_back` diver; gates nothing. */
  reEntryAsk: ReEntryAsk | null;
  /** Easing back, far enough out (`reEntryWindowOpen`), and for the third offer a published refresher course. */
  refresherCourseOffered: boolean;
  /** Present only when the level gate is unmet by "I'm not certified yet"; the intro course or null. */
  certificationNotYet: { introCourse: { title: string; href: string } | null } | null;
  reEntryOffersOpen: boolean;
  nitroxCardVerified: boolean;
  /** Only decides whether the fit form asks for a card; never a fill or boarding gate. */
  nitroxCardOnFile: boolean;
  /** False while the seat is held. Decides only the logbook suggestion; never a gate. */
  holdsCertification: boolean;
  /** On a course session only (0 elsewhere). */
  meetingDayCount: number;
  meetingDays: { startsAt: Date; endsAt: Date }[];
  /** Projected: staff-only fit columns never reach the diver's browser. */
  rentalFit: DiverRentalFit | null;
  helpRequest: HelpRequest | null;
  helpRequestsOn: boolean;
  canPay: boolean;
  payment: Awaited<ReturnType<typeof getBookingPayment>>;
  depositBalanceCents: number | null;
  payableBalanceCents: number | null;
  paymentsAtShop: boolean;
  offersHotelPickup: boolean;
  lunchAboard: boolean;
  dietaryNote: string | null;
  /** Priced, unpaid and uncollectable here: owed at the shop, the party's unclaimed seats included. */
  owesAtShop: boolean;
  /** ADR 20261007-participant-types: a snorkeler or rider is not asked a diver's questions. */
  participantType: ParticipantType;
  /** On a course session, or a training dive for a course seat whose forms are signed on the enrollment. */
  asksCourseForms: boolean;
  /** A preview mirroring `refundBookingOnCancellation`. Never trust it for the refund: cancel re-derives it. */
  cancelPreview: "refund" | "forfeit" | "no_policy" | "unpaid";
  hotelPickupLocation: string | null;
  pickupTime: string | null;
  /** Mirrors `selfCancelBooking`'s pre-checks exactly, so the page never draws a control that is refused. */
  canCancelBooking: boolean;
  /**
   * After the departure the page says the shop could not take them. The category is never carried
   * (H-20261015-who-may-turn-someone).
   */
  turnedAway: boolean;
  /** Before the day is over: only that the shop released it, with no category or day-of controls. */
  seatReleased: boolean;
  /**
   * The same moment a seat may be released, never on a held or party member's seat; capacity is
   * `addPartySeat`'s own.
   */
  canAddSeat: boolean;
  /** A fact about the lead and the shop; which seats are owed is `PartySeatClaim.payable`. */
  canPayPartySeats: boolean;
  /** `open` is `canSayRunningLate` now; `saidAt` is when the diver said it, on a seat still to arrive. */
  runningLate: { open: boolean; saidAt: Date | null };
  /**
   * Open while a paid, releasable, unheld own seat could ask; a receipt while one stands
   * (H-20261014-ask-to-move). The move itself is staff's.
   */
  moveAsk: "open" | PendingMoveAsk | null;
  /**
   * `trips.status`, not the booking's: a blow-out leaves every seat `booked`, so `detail.cancelled` alone
   * would tell a stranded diver to pack.
   */
  departureCancelled: boolean;
  /** A first trip with the shop or a long-gap return, whether or not they said yes; null asks nothing. */
  welcomeOffer: OfferableWelcomeCue | null;
  welcomeShared: boolean;
  welcomeHello: WelcomeHello | null;
  /** Through `readLearningMaterials`, so only `https:` links reach the page. */
  learningMaterials: CourseLearningMaterial[];
  elearningCode: string | null;
  elearningSold: boolean;
  /** On this departure or another of the same course. */
  courseMaterialsDone: boolean;
  courseSession?: boolean;
  courseStarted: boolean;
};

export async function getReadyPageData(
  db: AppDb,
  bookingId: string,
  now: Date = nowDate(),
): Promise<ReadyPageData | null> {
  // Two chains side by side: the readiness detail and the page reads both start from the booking id.
  const [detail, page] = await Promise.all([
    getBookingReadinessDetail(db, bookingId),
    readyPageReads(db, bookingId, now),
  ]);
  if (!detail || !page) return null;
  const {
    row,
    trip,
    refresherCourseOffered,
    introCourse,
    reEntryOffersOpen,
    rentalFit,
    helpRequest,
    payment,
    depositBalance,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    materialsDoneElsewhere,
    pendingMoveAsk,
    elearningCode,
    holdsCertification,
    meetingDayCount,
    meetingDays,
  } = page;
  // `partly_refunded` settles too, or the page would invite a second full payment. `startBookingCheckout`
  // refuses it server-side as well.
  const settled = isCapturedPaymentStatus(payment?.status) || payment?.status === "waived";

  // A snorkeler is never asked for the dive fare.
  const perDiverPriceCents = seatListPriceCents(trip, trip.course, row.participantType);
  const canPay = Boolean(
    seatIsHeld(row.status) &&
      perDiverPriceCents &&
      !settled &&
      payment?.status !== "refunded" &&
      canAcceptPayments(stripeAccount) &&
      publicAppUrl(),
  );

  // `captured`, not `settled`: a waived booking has nothing to give back.
  const captured = isCapturedPaymentStatus(payment?.status);
  const cancelPreview: ReadyPageData["cancelPreview"] = !captured
    ? "unpaid"
    : trip.cancellationWindowHours
      ? withinCancellationWindow(trip, now)
        ? "refund"
        : "forfeit"
      : "no_policy";

  const identityHeld = row.identityUnconfirmedAt !== null;
  const canCancelBooking =
    row.status === "booked" &&
    !row.checkedIn &&
    !hasSailed(trip.startsAt, now) &&
    // H-20261015-aboard-diver-removal-at.
    !(
      await heldAtTheDoor(db, {
        shopId: row.shopId,
        tripId: row.tripId,
        startsAt: trip.startsAt,
        now,
        bookingIds: [bookingId],
      })
    ).has(bookingId);
  // A lead the page could charge pays before adding anyone: the link is shared, and unpaid seats could fill the boat.
  const canAddSeat =
    canCancelBooking && !identityHeld && row.partyLeadBookingId === null && (settled || !canPay);
  // Past the free window a paid cancel returns nothing right away.
  const moveAskable =
    canCancelBooking &&
    !identityHeld &&
    (cancelPreview === "forfeit" || cancelPreview === "no_policy");
  const moveAsk: ReadyPageData["moveAsk"] =
    moveAskable && trip.status !== "cancelled" ? (pendingMoveAsk ?? "open") : null;

  const canPayPartySeats =
    canCancelBooking &&
    !identityHeld &&
    row.partyLeadBookingId === null &&
    canAcceptPayments(stripeAccount) &&
    Boolean(publicAppUrl()) &&
    Boolean(row.personEmail);

  return {
    detail,
    shop: {
      id: row.shopId,
      slug: row.slug,
      defaultLocale: row.defaultLocale,
      currency: row.currency,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
      address: {
        street: row.addressStreet,
        locality: row.addressLocality,
        region: row.addressRegion,
        postalCode: row.addressPostalCode,
        country: row.addressCountry,
      },
      rentalItems: row.rentalItems,
      rentalPricing: row.rentalPricing,
      dockCallMinutes: row.dockCallMinutes,
      walletPassesEnabled: row.walletPassesEnabled,
      deskPayment: row.deskPayment,
    },
    trip: {
      id: row.tripId,
      plannedDives: trip.plannedDives,
      meetingPointLabel: trip.meetingPointLabel,
      meetingPointAddress: trip.meetingPointAddress,
      arrivalLandmark: trip.arrivalLandmark,
      arrivalParkingNote: trip.arrivalParkingNote,
      arrivalTransitNote: trip.arrivalTransitNote,
      arrivalLookFor: trip.arrivalLookFor,
      arrivalFirstInteraction: trip.arrivalFirstInteraction,
      course: trip.course
        ? {
            nitroxCompatible: trip.course.nitroxCompatible,
            includedRentalKinds: trip.course.includedRentalKinds,
            includedPersonalGear: trip.course.includedPersonalGear,
            scheduleDays: trip.course.scheduleDays,
          }
        : null,
      seatPriceCents: perDiverPriceCents,
    },
    person: {
      id: row.personId,
      email: row.personEmail,
      locale: row.personLocale,
    },
    emergencyContact: identityHeld
      ? { name: null, phone: null }
      : { name: row.emergencyContactName, phone: row.emergencyContactPhone },
    identityHeld,
    greetingName: identityHeld ? row.identityBookedAs?.trim() || "" : detail.person.fullName,
    bookingCreatedAt: row.bookingCreatedAt,
    carriedFactsConfirmedAt: row.carriedFactsConfirmedAt,
    fitConfirmation: identityHeld ? null : fitConfirmation,
    wantsNitrox: row.wantsNitrox,
    participantType: row.participantType,
    asksCourseForms: Boolean(trip.course) || row.trainingEnrollmentBookingId !== null,
    lastDivedBand: row.lastDivedBand,
    diveIntent: row.diveIntent,
    reEntryAsk: row.reEntryAsk,
    reEntryOffersOpen,
    refresherCourseOffered,
    certificationNotYet:
      !identityHeld &&
      detail.readiness.blockers.some((blocker) => blocker.code === "certification_not_yet")
        ? {
            introCourse: introCourse
              ? { title: introCourse.title, href: publicCoursePath(row.slug, introCourse.slug) }
              : null,
          }
        : null,
    nitroxCardVerified: !identityHeld && nitroxVerified.has(row.personId),
    nitroxCardOnFile: !identityHeld && nitroxOnFile.has(row.personId),
    holdsCertification,
    meetingDayCount,
    meetingDays,
    rentalFit: identityHeld ? null : toDiverRentalFit(rentalFit),
    helpRequest,
    // Only the question goes once pickups are off; a promised pickup still happens.
    hotelPickupLocation: row.hotelPickupLocation,
    pickupTime: row.pickupTime,
    canPay,
    payment,
    depositBalanceCents: depositBalance?.balanceCents ?? null,
    payableBalanceCents:
      depositBalance &&
      !depositBalance.invoiceOpen &&
      mayPayBalanceOnline(row, row.personEmail, stripeAccount)
        ? depositBalance.balanceCents
        : null,
    paymentsAtShop: !canAcceptPayments(stripeAccount) || !publicAppUrl(),
    offersHotelPickup: row.offersHotelPickup,
    helpRequestsOn: row.helpRequestsOn,
    lunchAboard: row.tripLunchAboard,
    dietaryNote: row.dietaryNote,
    paymentSettled: settled,
    groupHoldUntil: row.groupHoldUntil,
    owesAtShop: Boolean(perDiverPriceCents) && !settled && !canPay,
    cancelPreview,
    canCancelBooking,
    turnedAway: row.status === "no_show" && row.turnedAwayAt !== null,
    seatReleased: row.status === "no_show",
    canAddSeat,
    moveAsk,
    canPayPartySeats,
    runningLate: {
      open: canSayRunningLate({
        bookingStatus: row.status,
        checkedIn: row.checkedIn,
        tripStatus: trip.status,
        startsAt: trip.startsAt,
        now,
      }),
      saidAt: runningLateShown({
        bookingStatus: row.status,
        checkedIn: row.checkedIn,
        runningLateAt: row.runningLateAt,
      }),
    },
    departureCancelled: trip.status !== "scheduled",
    // `offerableWelcomeCue`: this page asks before consent; staff surfaces read the consented one.
    welcomeOffer: offerableWelcomeCue({
      lastDivedAt: welcomeInputs.get(bookingId)?.lastDivedAt ?? null,
      nonDiver: welcomeInputs.get(bookingId)?.nonDiver ?? false,
      tripEndsAt: trip.endsAt,
      now,
    }),
    welcomeShared: row.welcomeSharedAt !== null,
    welcomeHello: row.welcomeSharedAt !== null ? row.welcomeHello : null,
    learningMaterials: readLearningMaterials(trip.course?.learningMaterials),
    elearningCode,
    elearningSold: (trip.course?.eLearningPriceCents ?? 0) > 0,
    courseMaterialsDone: row.courseMaterialsDoneAt !== null || materialsDoneElsewhere,
    courseSession: row.tripCourseId !== null,
    courseStarted: trip.startsAt.getTime() <= now.getTime(),
  };
}

/**
 * What a blown-out day left standing, for one diver at one shop: only the called-off branch of `/ready`
 * asks. Person- and shop-scoped; none of it is about the seat.
 */
export async function carriedPreparationForDiver(
  db: AppDb,
  input: { shopId: string; personId: string; hasRentalFit: boolean },
): Promise<CarriedPreparation[]> {
  const [levelCards, signedWaivers, waiverTemplate, signerRows, declared] = await Promise.all([
    db
      .select()
      .from(cards)
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.shopId, input.shopId),
          eq(cards.personId, input.personId),
          isNull(cards.deletedAt),
        ),
      )
      .then((rows) => rows.map(asLevelCard)),
    listSignedWaiversByPerson(db, input.shopId, [input.personId]),
    getCurrentWaiverGeneration(db, input.shopId),
    // A minor's solo signature is not a release that was kept (`src/lib/people/guardian.ts`).
    db
      .select({ dateOfBirth: peopleWithRemoved.dateOfBirth, timezone: shops.timezone })
      .from(includingRemoved(peopleWithRemoved))
      .innerJoin(shops, eq(shops.id, peopleWithRemoved.shopId))
      .where(
        and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
      )
      .limit(1),
    peopleMinorDeclared(db, {
      shopId: input.shopId,
      personIds: [input.personId],
      now: nowDate(),
      calledOffToo: true,
    }),
  ]);
  const signer = signerRows[0];

  return carriedPreparation({
    waiver: shopWaiverStanding({
      personSignedWaivers: signedWaivers.get(input.personId) ?? [],
      currentTemplateVersion: waiverTemplate?.materialGeneration ?? null,
      signer: signer
        ? {
            dateOfBirth: signer.dateOfBirth,
            minorDeclared: declared.has(input.personId),
            timezone: signer.timezone,
          }
        : undefined,
    }),
    certifications: levelCards,
    hasRentalFit: input.hasRentalFit,
  });
}
