import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { getDb } from "@/db/client";
import { readPlannedFlySafe } from "@/db/safety/fly-safe-plan";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { listTripChangeEvents } from "@/db/trips/trip-change-events";
import { listTripDives } from "@/db/trips/trips";
import { getReadyPageData } from "@/features/boarding/ready";
import { tokenRoute } from "@/features/platform/token-route";
import { requestLocale } from "@/i18n/request";
import { buildDiverChecklist } from "@/lib/boarding/readiness-summary";
import { theBoatIsHome } from "@/lib/boarding/thread-steps";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { packingConfidence } from "@/lib/sites/diver-planning";
import { nowMs } from "@/lib/time/clock";
import { courseDaysForMeetings } from "@/lib/training/courses";
import { buildReadySnapshot } from "./ready-snapshot";

/**
 * **The copy of `/ready/<token>` a phone keeps for no signal**:
 * a JSON snapshot of one verified booking, fetched by the `/ready/` service
 * worker (`src/worker/ready-page-cache.ts`) each time the page is kept.
 *
 * Authorized exactly as the page is: the token in the path is the readiness
 * capability, and the answer is that booking's alone. Only the fields named in
 * `ReadySnapshotFacts` are read out of it, and none of them is a credential,
 * so the stored bytes carry no token, link or form.
 *
 * **Throttled like every other capability door**, before the token is looked
 * up, and answered **429**, never 404: the worker reads a 404 as "keep nothing"
 * and clears the copy, and a diver on a busy hotel network must not lose a good
 * copy because someone else's requests share their address.
 *
 * **404 means "keep nothing"**: a dead link, a cancelled seat, a departure
 * called off, a seat the shop released, a held identity or a boat already home
 * all answer the same, and the worker then clears the copy it holds.
 */
export const GET = tokenRoute({
  throttle: [{ bucket: "ready-offline", limit: RATE_LIMITS.capabilityAction, by: "address" }],
  open: async ({ token }) => {
    const db = await getDb();
    const capability = await verifyBookingCapability(db, { token, purpose: "readiness" });
    const data = capability ? await getReadyPageData(db, capability.bookingId) : null;
    const keepNothing =
      data?.kind !== "live" || data.departureCancelled || theBoatIsHome(data.detail.trip);
    return keepNothing ? null : data;
  },
  run: async ({ opened: data }) => {
    const db = await getDb();
    const { shop, detail } = data;
    const [fullShop, tripDives, changes, flySafe] = await Promise.all([
      getShopBySlug(db, shop.slug),
      listTripDives(db, shop.id, data.trip.id),
      listTripChangeEvents(db, shop.id, data.trip.id, data.bookingCreatedAt),
      readPlannedFlySafe(db, { ...data, person: { id: data.diver.personId } }),
    ]);
    // What the page's own checklist still has open, by the page's own builder.
    const openItems = buildDiverChecklist(detail.requirement, detail.readiness, {
      participantType: data.participantType,
      statedFree: detail.statedFree,
      trainingNoCardAsked: detail.trainingNoCardAsked,
    })
      .filter((item) => item.state !== "done")
      .map((item) => item.detailCode);
    const packing = packingConfidence({
      shopItems: fullShop?.packingList ?? [],
      rental: data.diver.rentalFit,
      briefs: (fullShop?.briefingMinutes ?? 15) > 0,
      courseIncluded: data.trip.course?.includedRentalKinds ?? [],
      rentedAtShop: [],
      includedPersonalGear: data.trip.course?.includedPersonalGear ?? [],
    });
    const courseDays = data.courseSession
      ? courseDaysForMeetings(data.trip.course?.scheduleDays ?? [], data.meetingDays.length)
      : [];
    const snapshot = buildReadySnapshot({
      courseSession: data.courseSession,
      courseMeetings: data.courseSession
        ? data.meetingDays.map((day, index) => ({
            startsAt: day.startsAt,
            endsAt: day.endsAt,
            meetingPlace: courseDays[index]?.meetingPlace,
          }))
        : [],
      locale: await requestLocale(shop.defaultLocale),
      generatedAt: nowMs(),
      shop: {
        name: detail.shop.name,
        timezone: detail.shop.timezone,
        contactPhone: shop.contactPhone,
        contactEmail: shop.contactEmail,
        address: shop.address,
        dockCallMinutes: shop.dockCallMinutes,
      },
      trip: {
        title: detail.trip.title,
        startsAt: detail.trip.startsAt,
        endsAt: detail.trip.endsAt,
        meetingPointLabel: data.trip.meetingPointLabel,
        meetingPointAddress: data.trip.meetingPointAddress,
        arrivalLandmark: data.trip.arrivalLandmark,
        arrivalParkingNote: data.trip.arrivalParkingNote,
        arrivalTransitNote: data.trip.arrivalTransitNote,
        arrivalLookFor: data.trip.arrivalLookFor,
        arrivalFirstInteraction: data.trip.arrivalFirstInteraction,
      },
      pickup: { time: data.pickupTime, location: data.hotelPickupLocation },
      openItems,
      sites: tripDives.flatMap(({ diveSite }) => (diveSite?.name ? [diveSite.name] : [])),
      packing: { personal: packing.bringPersonal, bring: packing.bring },
      changes,
      flySafe,
    });
    return Response.json(snapshot, {
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  },
});
