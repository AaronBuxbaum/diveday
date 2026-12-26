import type { readTripPage } from "@/features/trips/trip-page";
import { diversTabState } from "../_arrivals/departure-record";
import { tripRosterActions } from "../_components/roster-actions";
import { addBandFor } from "../_components/seat-request-band";
import { paymentAsks } from "../_components/trip-page-asks";

/**
 * **The trip page's reads after the manifest, started together** (desk-ops-05): none waits on
 * another, and each awaited in turn cost the desk's most-opened page five extra round trips.
 */
export function readBesideManifest(input: {
  db: Parameters<typeof diversTabState>[0]["db"];
  shop: Parameters<typeof tripRosterActions>[0]["shop"];
  shopSlug: string;
  tripId: string;
  trip: Parameters<typeof diversTabState>[0]["trip"] & { boatId: string | null };
  overview: Parameters<typeof tripRosterActions>[0]["overview"];
  reading: ReturnType<typeof readTripPage>;
  now: Date;
  locale: string;
  t: Parameters<typeof diversTabState>[0]["t"];
  showDetails: boolean;
  stageReading: Parameters<typeof diversTabState>[0]["stage"];
  cancelled: boolean;
  scheduleDays: Parameters<typeof diversTabState>[0]["meetingWindows"];
  mayRetireRefusal: Parameters<typeof tripRosterActions>[0]["mayRetireRefusal"];
  mayCertifyStudent: boolean;
  notice: string | undefined;
  bid: string | undefined;
  diverq: string | undefined;
  rest: Parameters<typeof paymentAsks>[1]["params"];
}) {
  const { db, shop, shopSlug, tripId, trip, now, locale, t, showDetails, notice, bid, rest } =
    input;
  return Promise.all([
    showDetails ? input.reading.details() : null,
    // The desk while arrivals are open, or a finished departure's record; the stage is read with
    // it, since a diver counted out and not back keeps the departure open (`readDepartureStage`).
    diversTabState({
      db,
      shopId: shop.id,
      shopSlug,
      tripId,
      trip,
      now,
      locale,
      timeZone: shop.timezone,
      t,
      onDivers: !showDetails,
      stage: input.stageReading,
      cancelled: input.cancelled,
      meetingWindows: input.scheduleDays,
    }),
    tripRosterActions({
      db,
      shop,
      shopSlug,
      tripId,
      overview: input.overview,
      locale,
      now,
      mayRetireRefusal: input.mayRetireRefusal,
      mayCertifyStudent: input.mayCertifyStudent,
    }),
    paymentAsks(db, { shopId: shop.id, tripId, notice, bookingId: bid, params: rest }),
    input.reading.boat(trip.boatId),
    addBandFor(db, { shop, shopSlug, tripId, t }, { ...rest, diverq: input.diverq }),
  ]);
}
