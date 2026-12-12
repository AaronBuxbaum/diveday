import { JsonLd } from "@/components/JsonLd";
import { ShopReviews } from "@/components/ShopReviews";
import type { AppDb } from "@/db/client";
import type { pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { listPublishedShopReviews } from "@/features/after-the-dive/reviews";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import type { DiverTranslator } from "@/i18n/messages";
import type { ReviewAggregate } from "@/lib/after-the-dive/reviews";
import { publicAvailabilityPath } from "@/lib/public-site/public-routes";
import { absoluteUrl, scheduleJsonLd } from "@/lib/public-site/structured-data";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { SECTION_GAP } from "./shop-main";

/**
 * The review aggregate and published-review list, isolated behind its
 * `<Suspense>` boundary above — the slowest of the page's independent reads,
 * now free to stream in behind the shell and trip list rather than gate them.
 * Also carries the page's structured-data script tag: its `aggregateRating`
 * and `review` items both come from this same fetch, so one read serves all
 * three rather than three.
 */
export async function ScheduleReviewsSection({
  db,
  shop,
  aggregate,
  upcoming,
  origin,
  locale,
  tz,
  t,
}: {
  db: AppDb;
  shop: NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;
  /** Read once, at the top of the page, for the hero's rating line. */
  aggregate: ReviewAggregate;
  upcoming: Awaited<ReturnType<typeof pagedUpcomingTripsWithCounts>>["trips"];
  origin: string | null;
  locale: string;
  tz: string;
  t: DiverTranslator;
}) {
  // Off, no review is listed and none rides in the structured data; the
  // schedule's own events still do.
  const reviews = shop.reviewsEnabled ? await listPublishedShopReviews(db, shop.id) : [];
  const structuredData = scheduleJsonLd(
    shop,
    upcoming.map((trip) => ({
      id: trip.id,
      title: trip.title,
      description: trip.description,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      capacity: trip.capacity,
      booked: trip.booked,
      priceCents: perDiverBookingPriceCents(trip, trip.course),
      diveSiteName: trip.diveSite?.name ?? null,
      conditionsHold: trip.conditionsHold,
    })),
    origin,
    aggregate,
    reviews.flatMap((review) =>
      review.comment
        ? [
            {
              reviewer: review.reviewer,
              rating: review.rating,
              comment: review.comment,
              divedAt: review.divedAt,
            },
          ]
        : [],
    ),
    {
      // The agent-facing availability document — named only
      // while the shop is listed; an opted-out shop's document is a 404, and
      // a graph that pointed at one would be publishing a broken link.
      availabilityUrl: shop.searchListingOptOutAt
        ? null
        : absoluteUrl(origin, publicAvailabilityPath(shop.slug)),
    },
  );
  return (
    <>
      <JsonLd data={structuredData} />
      <ShopReviews
        className={SECTION_GAP}
        aggregate={aggregate}
        reviews={reviews}
        shopSlug={shop.slug}
        locale={locale}
        timezone={tz}
        t={t}
      />
    </>
  );
}
