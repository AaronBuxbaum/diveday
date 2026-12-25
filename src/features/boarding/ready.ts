import { and, eq, isNull } from "drizzle-orm";
import { heldAtTheDoor } from "@/db/boarding/aboard-at-sea";
import { getBookingReadinessDetail } from "@/db/boarding/readiness";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { AppDb } from "@/db/client";
import { diveDayCountForSeat } from "@/db/day/welcome-cues";
import { toDiverRentalFit } from "@/db/gear/rental-fit";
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
import { mayPayBalanceOnline } from "@/features/money/payable-balance";
import { siteSightings } from "@/features/sites/trip-sightings";
import { canSayRunningLate, runningLateShown } from "@/lib/boarding/running-late";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import { offerableWelcomeCue } from "@/lib/day/welcome-cue";
import { publicAppUrl } from "@/lib/messages/notifications/index";
import { seatListPriceCents, withinCancellationWindow } from "@/lib/money/deposits";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { type DiveDayMilestone, diveDayMilestone } from "@/lib/people/visit-milestones";
import { publicCoursePath } from "@/lib/public-site/public-routes";
import { type TicketSighting, ticketSighting } from "@/lib/sites/sightings";
import { nowDate } from "@/lib/time/clock";
import { courseDaysForMeetings, readLearningMaterials } from "@/lib/training/courses";
import { hasSailed } from "@/lib/trips/trips";
import { shopWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import type {
  LiveReadyPage,
  ReadyPageData,
  ReadyPageFacts,
  ReadyThreadData,
  SeatFacts,
  SeatOwnerFacts,
  ThreadFacts,
} from "./ready-page";
import { meetingDayRows, type ReadyPageReads, readyPageReads } from "./ready-page-reads";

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
      ...day,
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

type ReadinessDetail = NonNullable<Awaited<ReturnType<typeof getBookingReadinessDetail>>>;

function readyFacts({ row, trip }: ReadyPageReads, detail: ReadinessDetail): ReadyPageFacts {
  return {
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
      // A snorkeler is never asked for the dive fare.
      seatPriceCents: seatListPriceCents(trip, trip.course, row.participantType),
    },
    detail: { shop: detail.shop, trip: detail.trip },
  };
}

function seatFacts(page: ReadyPageReads, facts: ReadyPageFacts): SeatFacts {
  const { row, trip } = page;
  return {
    ...facts,
    departureCancelled: trip.status !== "scheduled",
    participantType: row.participantType,
    lastDivedBand: row.lastDivedBand,
    diveIntent: row.diveIntent,
    reEntryAsk: row.reEntryAsk,
    reEntryOffersOpen: page.reEntryOffersOpen,
    refresherCourseOffered: page.refresherCourseOffered,
    offersHotelPickup: row.offersHotelPickup,
    // Only the question goes once pickups are off; a promised pickup still happens.
    hotelPickupLocation: row.hotelPickupLocation,
    lunchAboard: row.tripLunchAboard,
    dietaryNote: row.dietaryNote,
    helpRequest: page.helpRequest,
  };
}

function ownerFacts(page: ReadyPageReads, bookingId: string, now: Date): SeatOwnerFacts {
  const { row } = page;
  const welcome = page.welcomeInputs.get(bookingId);
  return {
    personId: row.personId,
    rentalFit: toDiverRentalFit(page.rentalFit),
    // `offerableWelcomeCue`: this page asks before consent; staff surfaces read the consented one.
    welcomeOffer: offerableWelcomeCue({
      lastDivedAt: welcome?.lastDivedAt ?? null,
      nonDiver: welcome?.nonDiver ?? false,
      tripEndsAt: page.trip.endsAt,
      now,
    }),
    welcomeShared: row.welcomeSharedAt !== null,
    welcomeHello: row.welcomeSharedAt !== null ? row.welcomeHello : null,
  };
}

async function seatStanding(db: AppDb, page: ReadyPageReads, bookingId: string, now: Date) {
  const { row, trip } = page;
  // `partly_refunded` settles too, or the page would invite a second full payment. `startBookingCheckout`
  // refuses it server-side as well.
  const settled =
    isCapturedPaymentStatus(page.payment?.status) || page.payment?.status === "waived";
  // `captured`, not `settled`: a waived booking has nothing to give back.
  const captured = isCapturedPaymentStatus(page.payment?.status);
  const cancelPreview: ReadyThreadData["cancelPreview"] = !captured
    ? "unpaid"
    : trip.cancellationWindowHours
      ? withinCancellationWindow(trip, now)
        ? "refund"
        : "forfeit"
      : "no_policy";
  const canCancelBooking =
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
  const chargesOnline = canAcceptPayments(page.stripeAccount) && Boolean(publicAppUrl());
  return { settled, cancelPreview, canCancelBooking, chargesOnline };
}

type SeatStanding = Awaited<ReturnType<typeof seatStanding>>;

function threadFacts(
  page: ReadyPageReads,
  seat: SeatFacts,
  standing: SeatStanding,
  { paidOnlyExtras }: ReadinessDetail,
  now: Date,
): ThreadFacts {
  const { row, trip } = page;
  return {
    ...seat,
    meetingDayCount: page.meetingDayCount,
    meetingDays: page.meetingDays,
    pickupTime: row.pickupTime,
    courseSession: row.tripCourseId !== null,
    courseStarted: trip.startsAt.getTime() <= now.getTime(),
    learningMaterials: readLearningMaterials(trip.course?.learningMaterials),
    elearningCode: page.elearningCode,
    elearningSold: (trip.course?.eLearningPriceCents ?? 0) > 0,
    courseMaterialsDone: row.courseMaterialsDoneAt !== null || page.materialsDoneElsewhere,
    bookingCreatedAt: row.bookingCreatedAt,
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
    payment: page.payment,
    paymentSettled: standing.settled && !paidOnlyExtras,
    paymentsAtShop: !standing.chargesOnline,
    depositBalanceCents: page.depositBalance?.balanceCents ?? page.deskBalanceCents,
    groupHoldUntil: row.groupHoldUntil,
    canCancelBooking: standing.canCancelBooking,
    cancelPreview: standing.cancelPreview,
  };
}

function livePage(
  page: ReadyPageReads,
  thread: ThreadFacts,
  owner: SeatOwnerFacts,
  { settled, chargesOnline, canCancelBooking, cancelPreview }: SeatStanding,
  detail: ReadinessDetail,
): LiveReadyPage {
  const { row, trip, introCourse, depositBalance } = page;
  const priced = Boolean(thread.trip.seatPriceCents);
  const canPay = priced && !settled && page.payment?.status !== "refunded" && chargesOnline;
  const releasableLead = canCancelBooking && row.partyLeadBookingId === null;
  // Past the free window a paid cancel returns nothing right away.
  const moveAskable =
    canCancelBooking && (cancelPreview === "forfeit" || cancelPreview === "no_policy");

  return {
    ...thread,
    kind: "live",
    detail: {
      ...thread.detail,
      requirement: detail.requirement,
      siteRequirement: detail.siteRequirement,
      statedFree: detail.statedFree,
      trainingNoCardAsked: detail.trainingNoCardAsked,
      readiness: detail.readiness,
    },
    diver: {
      ...owner,
      email: row.personEmail,
      emergencyContact: { name: row.emergencyContactName, phone: row.emergencyContactPhone },
      fitConfirmation: page.fitConfirmation,
      nitroxCardVerified: page.nitroxVerified.has(row.personId),
      nitroxCardOnFile: page.nitroxOnFile.has(row.personId),
      holdsCertification: row.holdsAnyCertification,
      certificationNotYet: detail.readiness.blockers.some(
        (blocker) => blocker.code === "certification_not_yet",
      )
        ? {
            introCourse: introCourse
              ? { title: introCourse.title, href: publicCoursePath(row.slug, introCourse.slug) }
              : null,
          }
        : null,
    },
    wantsNitrox: row.wantsNitrox,
    carriedFactsConfirmedAt: row.carriedFactsConfirmedAt,
    helpRequestsOn: row.helpRequestsOn,
    asksCourseForms: Boolean(trip.course) || row.trainingEnrollmentBookingId !== null,
    canPay,
    payableBalanceCents:
      depositBalance &&
      !depositBalance.deskCollects &&
      mayPayBalanceOnline(row, row.personEmail, page.stripeAccount)
        ? depositBalance.balanceCents
        : null,
    owesAtShop: priced && !settled && !canPay,
    // A lead the page could charge pays before adding anyone: the link is shared, and unpaid seats could fill the boat.
    canAddSeat: releasableLead && (settled || !canPay),
    canPayPartySeats: releasableLead && chargesOnline && Boolean(row.personEmail),
    moveAsk: moveAskable && trip.status !== "cancelled" ? (page.pendingMoveAsk ?? "open") : null,
  };
}

export async function getReadyPageData(
  db: AppDb,
  { shopId, bookingId }: { shopId: string; bookingId: string },
  now: Date = nowDate(),
): Promise<ReadyPageData | null> {
  // Two chains side by side: the readiness detail and the page reads both start from the booking id.
  const [detail, page] = await Promise.all([
    getBookingReadinessDetail(db, shopId, bookingId),
    readyPageReads(db, bookingId, now),
  ]);
  if (!detail || !page) return null;
  const { row } = page;
  const facts = readyFacts(page, detail);
  if (row.status === "cancelled") return { ...facts, kind: "cancelled" };

  const seat = seatFacts(page, facts);
  const identityHeld = row.identityUnconfirmedAt !== null;
  const owner = ownerFacts(page, bookingId, now);
  if (row.status === "no_show") {
    return { ...seat, kind: "released", diver: identityHeld ? null : owner };
  }

  const standing = await seatStanding(db, page, bookingId, now);
  const thread = threadFacts(page, seat, standing, detail, now);
  if (identityHeld) return { ...thread, kind: "held" };
  return livePage(page, thread, owner, standing, detail);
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
