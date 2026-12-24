import type { CertificationLevel, CertRequirementSource } from "@/lib/boarding/readiness";
import { currencyFractionDigits, minorToMajor } from "@/lib/money/money";
import { publicSchedulePath, publicTripPath } from "@/lib/public-site/public-routes";
import { absoluteUrl } from "@/lib/public-site/structured-data";
import { nowDate } from "@/lib/time/clock";
import { shiftInstantByCalendarDays, zonedIsoString } from "@/lib/time/zoned";
import { spotsRemaining } from "@/lib/trips/trips";

/**
 * The shop's open seats for a reader that is not a person (an AI travel agent): the next two weeks of public departures with a seat, each with one URL. The booking still happens on the booking page; nothing here accepts a POST.
 * Nothing about a person (the line `structured-data.ts` holds), codes never sentences, and only what the public schedule shows an anonymous visitor.
 */

/** How far ahead the document looks. Two weeks: the horizon an agent plans a trip on. */
export const AVAILABILITY_WINDOW_DAYS = 14;

/** Bump when a field changes meaning; adding a field is not a new version. */
export const AVAILABILITY_SCHEMA = "diveday/availability/v1";

export type AvailabilityShop = {
  name: string;
  slug: string;
  timezone: string;
  currency: string;
};

export type AvailabilityTripInput = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  booked: number;
  priceCents: number | null;
  /** A held departure pauses bookings, whatever its seats say. */
  conditionsHold: boolean;
  sites: readonly string[];
  requirement: CertRequirementSource | null;
};

type AvailabilityDeparture = {
  id: string;
  title: string;
  /** Shop wall clock with its offset, e.g. `2026-07-25T07:30:00-04:00`. */
  starts_at: string;
  ends_at: string;
  time_zone: string;
  sites: string[];
  /** Decimal string in the currency's own places ("130.00", "5000"), or null for an unpriced charter. */
  price: { amount: string; currency: string } | null;
  certification: {
    minimum_level: CertificationLevel | null;
    required_specialties: string[];
    requires_nitrox: boolean;
  } | null;
  seats_open: number;
  booking_url: string;
};

export type AvailabilityDocument = {
  schema: typeof AVAILABILITY_SCHEMA;
  generated_at: string;
  shop: {
    name: string;
    slug: string;
    time_zone: string;
    currency: string;
    schedule_url: string;
  };
  window: { from: string; to: string };
  departures: AvailabilityDeparture[];
};

export function availabilityWindow(now: Date, timeZone: string): { from: Date; to: Date } {
  return { from: now, to: shiftInstantByCalendarDays(now, AVAILABILITY_WINDOW_DAYS, timeZone) };
}

export function seatsOpen(
  trip: Pick<AvailabilityTripInput, "capacity" | "booked" | "conditionsHold">,
) {
  if (trip.conditionsHold) return 0;
  return spotsRemaining(trip);
}

/** The window and seat test are applied again here, so a caller handing in a wider list still publishes only what an agent can act on. */
export function availabilityDocument(
  shop: AvailabilityShop,
  trips: readonly AvailabilityTripInput[],
  origin: string,
  now: Date = nowDate(),
): AvailabilityDocument {
  const tz = shop.timezone;
  const currency = shop.currency.toUpperCase();
  const window = availabilityWindow(now, tz);
  const departures = trips
    .filter(
      (trip) =>
        seatsOpen(trip) > 0 &&
        trip.startsAt.getTime() >= window.from.getTime() &&
        trip.startsAt.getTime() < window.to.getTime(),
    )
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id))
    .map((trip) => ({
      id: trip.id,
      title: trip.title,
      starts_at: zonedIsoString(trip.startsAt, tz),
      ends_at: zonedIsoString(trip.endsAt, tz),
      time_zone: tz,
      sites: [...trip.sites],
      price:
        trip.priceCents === null
          ? null
          : {
              amount: minorToMajor(trip.priceCents, currency).toFixed(
                currencyFractionDigits(currency),
              ),
              currency,
            },
      certification: trip.requirement
        ? {
            minimum_level: trip.requirement.minimumCertificationLevel,
            required_specialties: [...trip.requirement.requiredSpecialties],
            requires_nitrox: trip.requirement.requiresNitrox,
          }
        : null,
      seats_open: seatsOpen(trip),
      booking_url: mustAbsolute(origin, publicTripPath(shop.slug, trip.id)),
    }));

  return {
    schema: AVAILABILITY_SCHEMA,
    generated_at: now.toISOString(),
    shop: {
      name: shop.name,
      slug: shop.slug,
      time_zone: tz,
      currency,
      schedule_url: mustAbsolute(origin, publicSchedulePath(shop.slug)),
    },
    window: { from: zonedIsoString(window.from, tz), to: zonedIsoString(window.to, tz) },
    departures,
  };
}

/** The route always passes a real origin; a relative `booking_url` still beats no document. */
function mustAbsolute(origin: string, path: string): string {
  return absoluteUrl(origin, path) ?? path;
}
