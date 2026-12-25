import { cache } from "react";
import type { auth } from "@/db/accounts/auth";
import {
  getTripRequirements,
  getTripSiteRequirement,
  tripRequirementSummaries,
} from "@/db/boarding/readiness";
import { liveBookingLink, verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { getBookingForTrip } from "@/db/bookings/bookings";
import { getDepartureInterestForTrip } from "@/db/bookings/interests";
import { type AppDb, getDb } from "@/db/client";
import { bookingConfirmationMailState } from "@/db/messages/notification-deliveries";
import { getLatestCheckoutForBooking } from "@/db/money/checkouts";
import { tripMayTakeACode } from "@/db/money/shop-promos";
import { withTranslatedFields } from "@/db/shop-setup/shop-text-translations";
import { listDiveSiteBriefingExtras } from "@/db/sites/dive-sites";
import { listTripChangeEvents } from "@/db/trips/trip-change-events";
import {
  getTripWithBooked,
  listTripDives,
  listTripScheduleDays,
  pagedUpcomingTripsWithCounts,
  tripCrewSpokenLanguages,
} from "@/db/trips/trips";
import { isLiveShopStaff } from "@/features/accounts/session";
import { getShopReviewAggregate, listSiteReviews } from "@/features/after-the-dive/reviews";
import { readKnownDiver } from "@/features/bookings/booking-handoff";
import { diverCrewWithAway } from "@/features/crew-and-boats/crew-away-diver";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import { siteSightings } from "@/features/sites/trip-sightings";
import { publicRunOf } from "@/features/trips/series-next";
import { requestLocale } from "@/i18n/request";
import type { SiteCertRequirement } from "@/lib/boarding/readiness";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import { hasSailed, seatsOnSale } from "@/lib/trips/trips";
import { payAtBookingFor } from "./pay-at-booking";

/** The trip the page hands its client booking form, projected (`booking-form-trip.ts`). */
export { bookingFormTrip } from "./booking-form-trip";

/**
 * **The departure, read once per render**: `generateMetadata` and the page body both need the row,
 * and two calls to `getTripWithBooked` were two statements for one fact.
 */
export const publicTripRecord = cache(async (shopId: string, tripId: string) =>
  getTripWithBooked(await getDb(), shopId, tripId),
);

type Shop = NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;

/** One departure of the shop's board, with what it asks of anybody. */
type BoardDeparture = Awaited<ReturnType<typeof pagedUpcomingTripsWithCounts>>["trips"][number] & {
  requirement: SiteCertRequirement | null;
};

/** What the request asked this page for, already narrowed by the page. */
export type TripPageRequest = {
  tripId: string;
  isEmbed: boolean;
  bookingToken: string | undefined;
  interestId: string | undefined;
  handoffToken: string | null;
  /** `?pay=due`: the embed's confirmation links the booking's open checkout. */
  payDue: boolean;
  /** Started by the page, never awaited before the wave: the live-staff check chains off it. */
  session: ReturnType<typeof auth>;
  now: Date;
};

type PublicTrip = Awaited<ReturnType<typeof publicTripRecord>>;
type ConfirmedBooking = Awaited<ReturnType<typeof getBookingForTrip>> | null;

// The embed's short confirmation renders only from a verified `confirm`
// capability — never from a raw booking id in the URL (design principle 6:
// trustworthy by inspection; CR-003). A guessed/leaked booking UUID alone is
// not a credential; only a token this server itself issued verifies here.
//
// `isEmbed` first, and it is the *whole* gate: outside the frame a booking
// lands on `/ready` and no `confirm` token is ever minted (ADR
// 20260820-one-page-after-booking), so an unframed `?booking=` can only be a
// stale link or a guess. Refusing to look at it at all is the narrower
// answer than verifying a token nothing issues any more.
function confirmedForEmbed(
  db: AppDb,
  shopId: string,
  { tripId, isEmbed, bookingToken }: Pick<TripPageRequest, "tripId" | "isEmbed" | "bookingToken">,
): Promise<ConfirmedBooking> {
  return isEmbed && bookingToken
    ? verifyBookingCapability(db, { token: bookingToken, purpose: "confirm" }).then((capability) =>
        capability
          ? getBookingForTrip(db, { shopId: shopId, tripId, bookingId: capability.bookingId })
          : null,
      )
    : Promise.resolve(null);
}

// The browser's own readiness link for that booking, **read, never minted**: the booking action
// issued it before landing here, and an anonymous GET writes nothing.
async function readinessLinkOf(db: AppDb, shopId: string, booked: ConfirmedBooking) {
  if (!booked) return null;
  const token = await liveBookingLink(db, {
    shopId,
    bookingId: booked.booking.id,
    purpose: "readiness",
    delivered: false,
  });
  return token ? readinessLinkPath(token) : null;
}

// Two queries for the whole day's briefings, not two per dive — and what the crew has actually
// logged at those sites this month, batched over the whole day for the same reason: this is a
// public page, and a query per site per departure is how one becomes slow.
async function briefingFor(
  db: AppDb,
  shop: Shop,
  dives: Awaited<ReturnType<typeof listTripDives>>,
  isEmbed: boolean,
) {
  const siteIds = dives
    .map(({ diveSite }) => diveSite?.id)
    .filter((id): id is string => Boolean(id));
  const [extras, seen, siteReviews] = await Promise.all([
    listDiveSiteBriefingExtras(db, shop.id, siteIds),
    // Sightings switched off on Features: no "seen here" beat.
    shop.sightingsEnabled ? siteSightings(db, shop.id, siteIds) : new Map(),
    // What earlier divers said about these sites, under the plan.
    isEmbed || !shop.reviewsEnabled ? [] : listSiteReviews(db, shop.id, siteIds),
  ]);
  return { extras, seen, siteReviews };
}

// Pay-at-booking: the one rule `bookSpot` asks too (`payAtBookingFor`).
async function paymentFor(db: AppDb, shop: Shop, found: PublicTrip) {
  const { stripeAccount, payAtBooking } = await payAtBookingFor(db, { shop, trip: found });
  return {
    stripeAccount,
    payAtBooking,
    offerCodeField:
      payAtBooking && found
        ? await tripMayTakeACode(db, { shopId: shop.id, tripId: found.id })
        : false,
  };
}

// One read of the shop's own board, feeding both lists of other boats below, and only when one
// could show.
async function otherBoats(
  db: AppDb,
  shopId: string,
  found: PublicTrip,
  { now, settled }: { now: Date; settled: boolean },
): Promise<{ departures: BoardDeparture[]; ceiling: SiteCertRequirement | null }> {
  if (!found || hasSailed(found.startsAt, now) || found.conditionsHold || settled) {
    return { departures: [], ceiling: null };
  }
  const departures = (
    await pagedUpcomingTripsWithCounts(db, shopId, {
      now,
      limit: 50,
      hasSpace: true,
      publicOnly: true,
    })
  ).trips.map(seatsOnSale);
  const asks = await tripRequirementSummaries(db, shopId, [
    found.id,
    ...departures.map((departure) => departure.id),
  ]);
  return {
    departures: departures.map((departure) => ({
      ...departure,
      requirement: asks.get(departure.id) ?? null,
    })),
    ceiling: asks.get(found.id) ?? null,
  };
}

/** **Everything the public trip page reads after the shop**, sent as one wave. */
export async function readTripPage(
  db: AppDb,
  shop: Shop,
  {
    tripId,
    isEmbed,
    bookingToken,
    interestId,
    handoffToken,
    payDue,
    session,
    now,
  }: TripPageRequest,
) {
  // **Every read this page makes is one wave**. A read that needs another's answer chains off that
  // one promise inside the wave — the booking off its verified capability, the briefings off the
  // day's dives, the payment account and the other boats off the trip — rather than waiting for the
  // whole wave before it.
  const locale = await requestLocale(shop.defaultLocale);
  const described = { shop, locale, kind: "trip", fields: ["description"] } as const;
  const tripRead = publicTripRecord(shop.id, tripId)
    .then((row) => row && seatsOnSale(row))
    .then((row) => row && withTranslatedFields(db, { ...described, row }));
  const tripDivesRead = listTripDives(db, shop.id, tripId);
  const confirmedRead = confirmedForEmbed(db, shop.id, { tripId, isEmbed, bookingToken });
  const readinessLinkRead = confirmedRead.then((booked) => readinessLinkOf(db, shop.id, booked));
  const waitlistRead = interestId
    ? getDepartureInterestForTrip(db, { shopId: shop.id, tripId, interestId })
    : Promise.resolve(null);
  const [
    staffPreview,
    trip,
    tripDives,
    meetingDays,
    crewLanguages,
    publicCrew,
    changeEvents,
    knownDiver,
    confirmed,
    waitlistConfirmation,
    briefing,
    requirement,
    siteRequirement,
    payment,
    mailState,
    paymentUrl,
    board,
    reviewAggregate,
    run,
    readinessLink,
  ] = await Promise.all([
    // A staffer looking at their own shop's booking page is *previewing* it, so it renders rather
    // than redirecting to the management view.
    !isEmbed && session.then((reader) => isLiveShopStaff(db, shop.id, reader)),
    tripRead,
    tripDivesRead,
    // Shop-scoped by the query's own join on `trips.shop_id`, like every other read on this page.
    listTripScheduleDays(db, shop.id, tripId),
    tripCrewSpokenLanguages(db, shop.id, tripId),
    // Only the crew who said yes.
    tripRead.then((found) => (found ? diverCrewWithAway(db, shop.id, found, shop.timezone) : [])),
    listTripChangeEvents(db, shop.id, tripId),
    // **The door remembers who opened it** (ADR 20260906-before-you-ask, decision 3).
    handoffToken && !isEmbed ? readKnownDiver(db, { shopId: shop.id, token: handoffToken }) : null,
    confirmedRead,
    waitlistRead,
    tripDivesRead.then((dives) => briefingFor(db, shop, dives, isEmbed)),
    // **What this trip asks of anybody**, read for every visitor rather than only for a diver who
    // already holds a seat (DOM-M6; see the note where it is combined below).
    getTripRequirements(db, shop.id, tripId),
    getTripSiteRequirement(db, shop.id, tripId),
    tripRead.then((found) => paymentFor(db, shop, found)),
    // Only say mail is on its way when it actually went, and name the waiver
    // only when the confirmation carried one.
    confirmedRead.then((booked) =>
      booked ? bookingConfirmationMailState(db, shop.id, booked.booking.id) : ("none" as const),
    ),
    // The checkout a `?pay=due` confirmation links to, chained off the verified booking inside the
    // wave rather than awaited in the JSX after it.
    confirmedRead.then(async (booked) =>
      payDue && booked
        ? ((await getLatestCheckoutForBooking(db, shop.id, booked.booking.id))?.checkoutUrl ?? null)
        : null,
    ),
    Promise.all([tripRead, confirmedRead, waitlistRead]).then(([found, booked, waiting]) =>
      otherBoats(db, shop.id, found, { now, settled: Boolean(booked || waiting) }),
    ),
    // The shop's rating rides along as the organizer's `aggregateRating` in
    // the standalone page's structured data.
    isEmbed || !shop.reviewsEnabled ? null : getShopReviewAggregate(db, shop.id),
    // A repeating departure's cadence and its next date.
    tripRead.then((found) =>
      found?.seriesId ? publicRunOf(db, { shopId: shop.id, tripId: found.id, now }) : null,
    ),
    readinessLinkRead,
  ]);
  return {
    staffPreview,
    trip,
    tripDives,
    meetingDays,
    crewLanguages,
    publicCrew,
    changeEvents,
    knownDiver,
    confirmed,
    waitlistConfirmation,
    briefing,
    requirement,
    siteRequirement,
    payment,
    mailState,
    paymentUrl,
    board,
    reviewAggregate,
    run,
    readinessLink,
  };
}
