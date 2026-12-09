import type { DiverTranslator } from "@/i18n/messages";
import { dockCallAt } from "@/lib/boarding/dock-call";
import { trimmedOrNull } from "@/lib/platform/text";
import type { ShopAddressParts } from "@/lib/shop-setup/shop-address";
import { formatTimeTz } from "@/lib/time/format";
import { meetingPointOf } from "@/lib/trips/meeting-point";

export type ArrivalCardShop = {
  name: string;
  slug: string;
  timezone: string;
  contactPhone: string | null;
  contactEmail: string | null;
  address: ShopAddressParts;
  /** The shop's recorded position, `[latitude, longitude]`, when it has one. */
  coordinates?: readonly [number, number] | null;
};

export type ArrivalCardTrip = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  meetingPointLabel: string | null;
  meetingPointAddress: string | null;
  arrivalLandmark: string | null;
  arrivalParkingNote: string | null;
  arrivalTransitNote: string | null;
  arrivalLookFor: string | null;
  arrivalFirstInteraction: string | null;
  arrivalPhotoUrl: string | null;
};

/** A shop row as the arrival card reads it: its name, zone, contact and address. */
export function arrivalCardShopOf(shop: {
  name: string;
  slug: string;
  timezone: string;
  contactPhone: string | null;
  contactEmail: string | null;
  addressStreet: string | null;
  addressLocality: string | null;
  addressRegion: string | null;
  addressPostalCode: string | null;
  addressCountry: string | null;
  latitude?: number | null;
  longitude?: number | null;
}): ArrivalCardShop {
  return {
    name: shop.name,
    slug: shop.slug,
    timezone: shop.timezone,
    contactPhone: shop.contactPhone,
    contactEmail: shop.contactEmail,
    address: {
      street: shop.addressStreet,
      locality: shop.addressLocality,
      region: shop.addressRegion,
      postalCode: shop.addressPostalCode,
      country: shop.addressCountry,
    },
    coordinates:
      shop.latitude != null && shop.longitude != null ? [shop.latitude, shop.longitude] : null,
  };
}

/** The arrival projection shared by the booked Ready view and saved card. */
export function arrivalCardFacts(shop: ArrivalCardShop, trip: ArrivalCardTrip) {
  // One reading of "where to go", shared with the mail and the printed pass
  // (`src/lib/trips/meeting-point.ts`), so the page and what the diver carries agree.
  const point = meetingPointOf({
    shopName: shop.name,
    shopAddress: shop.address,
    meetingPointLabel: trip.meetingPointLabel,
    meetingPointAddress: trip.meetingPointAddress,
    arrivalLandmark: trip.arrivalLandmark,
    arrivalParkingNote: trip.arrivalParkingNote,
  });
  return {
    label: point.label,
    address: point.address,
    mapQuery: point.mapQuery,
    // Only the shop's own position is on record. A meeting point the shop typed
    // elsewhere has an address and no coordinates, so it gets the link to a map
    // app and no embedded map: a map that cannot find the place opens on the
    // whole world and shows nothing the diver can use.
    mapCenter: trimmedOrNull(trip.meetingPointAddress) ? null : (shop.coordinates ?? null),
    landmark: point.landmark,
    parkingNote: point.parking,
    transitNote: trimmedOrNull(trip.arrivalTransitNote),
    lookFor: trimmedOrNull(trip.arrivalLookFor),
    firstInteraction: trimmedOrNull(trip.arrivalFirstInteraction),
    photoUrl: trimmedOrNull(trip.arrivalPhotoUrl),
  };
}

export function arrivalDockCallLine(
  t: DiverTranslator,
  startsAt: Date,
  dockCallMinutes: number | null | undefined,
  locale: string,
  timeZone: string,
): string | null {
  if (dockCallMinutes == null) return null;
  const at = dockCallAt(startsAt, dockCallMinutes);
  if (!at) return null;
  return t("ready.dockCallLine", {
    time: formatTimeTz(at, locale, timeZone),
    dock: t("notifications.common.dockCallMinutes", { minutes: dockCallMinutes }),
  });
}
