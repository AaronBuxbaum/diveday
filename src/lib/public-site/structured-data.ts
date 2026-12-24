import type { ReviewAggregate } from "@/lib/after-the-dive/reviews";
import {
  MAX_REVIEW_RATING,
  MIN_REVIEW_RATING,
  ratingIsRepresentative,
} from "@/lib/after-the-dive/reviews";
import { currencyFractionDigits, minorToMajor } from "@/lib/money/money";
import { spotsRemaining } from "@/lib/trips/trips";
import {
  publicCoursePath,
  publicDiveSitePath,
  publicSchedulePath,
  publicTripPath,
} from "./public-routes";

/**
 * schema.org JSON-LD for the public booking surface (ADR
 * 20260729-booking-page-structured-data), built only from data the pages show
 * an anonymous visitor: nothing personal. The embed emits none (the standalone
 * page is canonical).
 */

export type JsonLdValue = string | number | boolean | null | JsonLdObject | JsonLdValue[];
export type JsonLdObject = { [key: string]: JsonLdValue | undefined };

const SCHEMA_CONTEXT = "https://schema.org";

/** Absolute URL for a path, or null when no canonical origin is configured. */
export function absoluteUrl(origin: string | null, path: string): string | null {
  if (!origin) return null;
  try {
    return new URL(path, `${origin}/`).toString();
  } catch {
    return null;
  }
}

/** Drop null/undefined keys recursively: consumers read a null as a claim. */
export function pruneJsonLd(value: JsonLdValue | undefined): JsonLdValue | undefined {
  if (Array.isArray(value)) {
    const items = value.map(pruneJsonLd).filter((item): item is JsonLdValue => item != null);
    return items.length > 0 ? items : undefined;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .map(([key, item]) => [key, pruneJsonLd(item)] as const)
      .filter((entry): entry is readonly [string, JsonLdValue] => entry[1] != null);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  return value ?? undefined;
}

export type ShopForStructuredData = {
  name: string;
  slug: string;
  contactEmail: string | null;
  contactPhone: string | null;
  /** The shop's own currency for every `Offer`: a hardcoded USD publishes wrong prices. */
  currency: string;
  tagline?: string | null;
  description?: string | null;
  logoUrl?: string | null;
  /** Physical business address fields — see `shopAddressOf` for how they combine. */
  addressStreet: string | null;
  addressLocality: string | null;
  addressRegion: string | null;
  addressPostalCode: string | null;
  addressCountry: string | null;
};

/** Minor units as schema.org's decimal price, with the currency's own decimals ("5000" for JPY). */
function offerPrice(cents: number, currency: string): string {
  return minorToMajor(cents, currency).toFixed(currencyFractionDigits(currency));
}

/**
 * The shop's `aggregateRating`, or nothing: never with a count of zero, and never
 * for a curated set (`ratingIsRepresentative`, ADR 20260813-review-moderation-has-a-floor).
 */
function aggregateRatingOf(aggregate: ReviewAggregate | null): JsonLdObject | undefined {
  if (!aggregate || aggregate.average === null || aggregate.count < 1) return undefined;
  if (!ratingIsRepresentative(aggregate)) return undefined;
  return {
    "@type": "AggregateRating",
    ratingValue: aggregate.average,
    reviewCount: aggregate.count,
    bestRating: MAX_REVIEW_RATING,
    worstRating: MIN_REVIEW_RATING,
  };
}

export type ReviewForStructuredData = {
  /** The already-public byline `ShopReviews` renders; `""` omits the `author` node. */
  reviewer: string;
  rating: number;
  comment: string;
  /** The dive itself, not when the review was published — what a reader actually wants dated. */
  divedAt: Date;
};

/** Published reviews as `Review`s, only what `ShopReviews` already shows; nothing for an empty list. */
export function reviewsJsonLd(
  reviews: readonly ReviewForStructuredData[],
): JsonLdObject[] | undefined {
  if (reviews.length === 0) return undefined;
  return reviews.map((review) => ({
    "@type": "Review",
    author: review.reviewer ? { "@type": "Person", name: review.reviewer } : undefined,
    reviewRating: {
      "@type": "Rating",
      ratingValue: review.rating,
      bestRating: MAX_REVIEW_RATING,
      worstRating: MIN_REVIEW_RATING,
    },
    reviewBody: review.comment,
    datePublished: review.divedAt.toISOString(),
  }));
}

/** The shop's `PostalAddress`, partial if need be, or nothing when no field is set. */
export function shopAddressOf(shop: ShopForStructuredData): JsonLdObject | undefined {
  const { addressStreet, addressLocality, addressRegion, addressPostalCode, addressCountry } = shop;
  if (!addressStreet && !addressLocality && !addressRegion && !addressPostalCode && !addressCountry)
    return undefined;
  return {
    "@type": "PostalAddress",
    streetAddress: addressStreet,
    addressLocality,
    addressRegion,
    postalCode: addressPostalCode,
    addressCountry,
  };
}

/** The shop as a `SportsActivityLocation`, which carries an address. */
export function shopJsonLd(
  shop: ShopForStructuredData,
  origin: string | null,
  aggregate: ReviewAggregate | null = null,
  reviews: readonly ReviewForStructuredData[] = [],
): JsonLdObject {
  return {
    "@type": "SportsActivityLocation",
    name: shop.name,
    description: shop.description ?? shop.tagline ?? undefined,
    image: shop.logoUrl ?? undefined,
    url: absoluteUrl(origin, publicSchedulePath(shop.slug)),
    email: shop.contactEmail,
    telephone: shop.contactPhone,
    address: shopAddressOf(shop),
    aggregateRating: aggregateRatingOf(aggregate),
    review: reviewsJsonLd(reviews),
  };
}

export type TripForStructuredData = {
  id: string;
  title: string;
  description: string | null;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  booked: number;
  priceCents: number | null;
  /** Named dive site, when the trip has one — the closest thing to a venue a boat day has. */
  diveSiteName: string | null;
  /** A trip on a conditions hold is still scheduled; bookings are what pause. */
  conditionsHold: boolean;
};

/** One departure as an `Event`; `offers` only for a priced trip (`0` would publish "free"). */
function tripJsonLd(
  shop: ShopForStructuredData,
  trip: TripForStructuredData,
  origin: string | null,
  aggregate: ReviewAggregate | null = null,
): JsonLdObject | null {
  // No address, no Event: Google rejects an offline Event without `location.address`.
  const address = shopAddressOf(shop);
  if (!address) return null;
  const url = absoluteUrl(origin, publicTripPath(shop.slug, trip.id));
  const openSeats = spotsRemaining(trip);
  // A held or full trip is SoldOut: neither can be booked now.
  const available =
    openSeats > 0 && !trip.conditionsHold
      ? "https://schema.org/InStock"
      : "https://schema.org/SoldOut";

  return {
    "@type": "Event",
    name: trip.title,
    description: trip.description,
    startDate: trip.startsAt.toISOString(),
    endDate: trip.endsAt.toISOString(),
    // Scheduled even under a conditions hold: the departure is still on; SoldOut carries the fact.
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    url,
    maximumAttendeeCapacity: trip.capacity,
    remainingAttendeeCapacity: openSeats,
    // The reef's name at the shop's address, not the site's offshore coordinates.
    // `||`, not `??`: a blank site name must fall back to the shop, not publish `name: ""`.
    location: { "@type": "Place", name: trip.diveSiteName || shop.name, address },
    organizer: shopJsonLd(shop, origin, aggregate),
    offers:
      trip.priceCents === null
        ? undefined
        : {
            "@type": "Offer",
            price: offerPrice(trip.priceCents, shop.currency),
            priceCurrency: shop.currency.toUpperCase(),
            availability: available,
            url,
          },
  };
}

/** A single trip page's graph — one `Event`, context attached. */
export function tripPageJsonLd(
  shop: ShopForStructuredData,
  trip: TripForStructuredData,
  origin: string | null,
  aggregate: ReviewAggregate | null = null,
): JsonLdObject | null {
  const event = tripJsonLd(shop, trip, origin, aggregate);
  return event && { "@context": SCHEMA_CONTEXT, ...event };
}

/**
 * The schedule page's graph: the shop's upcoming departures as an `ItemList`,
 * or the shop alone when empty. `reviews` rides on the top-level node only,
 * never on a per-trip `organizer`.
 */
export function scheduleJsonLd({
  shop,
  trips,
  origin,
  aggregate = null,
  reviews = [],
  availabilityUrl,
}: {
  shop: ShopForStructuredData;
  trips: readonly TripForStructuredData[];
  origin: string | null;
  aggregate?: ReviewAggregate | null;
  reviews?: readonly ReviewForStructuredData[];
  /** The shop's availability document when listed, published as `subjectOf` (a `DataFeed`). */
  availabilityUrl?: string | null;
}): JsonLdObject {
  const subjectOf = availabilityFeedOf(availabilityUrl);
  // Built before the length test: with no address every Event is omitted.
  const events = trips
    .map((trip) => tripJsonLd(shop, trip, origin, aggregate))
    .filter((event): event is JsonLdObject => event !== null);
  if (events.length === 0) {
    return {
      "@context": SCHEMA_CONTEXT,
      ...shopJsonLd(shop, origin, aggregate, reviews),
      subjectOf,
    };
  }
  return {
    "@context": SCHEMA_CONTEXT,
    "@type": "ItemList",
    name: `Upcoming dives with ${shop.name}`,
    numberOfItems: events.length,
    itemListElement: events.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item,
    })),
    review: reviewsJsonLd(reviews),
    subjectOf,
  };
}

/** The availability document as a `DataFeed`, or nothing when there is none to point at. */
function availabilityFeedOf(url: string | null | undefined): JsonLdObject | undefined {
  if (!url) return undefined;
  return { "@type": "DataFeed", url, encodingFormat: "application/json" };
}

export type CourseForStructuredData = {
  slug: string;
  title: string;
  agency: string | null;
  summary: string | null;
  priceCents: number | null;
  durationText: string | null;
};

/** A course page as a `Course`; the agency rides in `educationalCredentialAwarded`. */
export function coursePageJsonLd(
  shop: ShopForStructuredData,
  course: CourseForStructuredData,
  origin: string | null,
  aggregate: ReviewAggregate | null = null,
): JsonLdObject {
  const url = absoluteUrl(origin, publicCoursePath(shop.slug, course.slug));
  return {
    "@context": SCHEMA_CONTEXT,
    "@type": "Course",
    name: course.title,
    description: course.summary ?? undefined,
    url,
    provider: shopJsonLd(shop, origin, aggregate),
    educationalCredentialAwarded: course.agency ? `${course.agency} ${course.title}` : course.title,
    offers:
      course.priceCents === null
        ? undefined
        : {
            "@type": "Offer",
            price: offerPrice(course.priceCents, shop.currency),
            priceCurrency: shop.currency.toUpperCase(),
            availability: "https://schema.org/InStock",
            url,
          },
    timeRequired: course.durationText,
  };
}

export type DiveSiteForStructuredData = {
  slug: string;
  name: string;
  description: string | null;
  locationName: string | null;
  forecastLatitude: number | null;
  forecastLongitude: number | null;
  imageUrls: string[];
};

/**
 * A dive site as a `TouristAttraction`, with its own offshore `geo` (honest here:
 * this is the place, not an Event). Departures are not modelled here: each
 * publishes its own `Event` on its booking page.
 */
export function diveSitePageJsonLd(
  shop: ShopForStructuredData,
  site: DiveSiteForStructuredData,
  origin: string | null,
): JsonLdObject {
  const hasCoordinates = site.forecastLatitude !== null && site.forecastLongitude !== null;
  return {
    "@context": SCHEMA_CONTEXT,
    "@type": "TouristAttraction",
    name: site.name,
    description: site.description,
    url: absoluteUrl(origin, publicDiveSitePath(shop.slug, site.slug)),
    image: site.imageUrls[0],
    geo: hasCoordinates
      ? {
          "@type": "GeoCoordinates",
          latitude: site.forecastLatitude,
          longitude: site.forecastLongitude,
        }
      : undefined,
    containedInPlace: site.locationName ? { "@type": "Place", name: site.locationName } : undefined,
  };
}
