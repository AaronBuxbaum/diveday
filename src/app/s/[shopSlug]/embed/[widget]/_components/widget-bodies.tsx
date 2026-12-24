import Link from "next/link";
import { notFound } from "next/navigation";
import { ReviewLedger } from "@/components/ShopReviews";
import { StarRating } from "@/components/StarRating";
import { buttonClass } from "@/components/ui/button";
import type { AppDb } from "@/db/client";
import { getTripWithBooked, pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import {
  getShopReviewAggregate,
  listPublishedShopReviewsPage,
} from "@/features/after-the-dive/reviews";
import type { shopBySlugCached } from "@/features/platform/shops-cached";
import { withLocalizedTemplateCopy } from "@/features/training/course-template-localization";
import { activeCourseAgencies, listActiveCourses } from "@/features/training/courses";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { courseDepthFormat } from "@/i18n/unit-labels";
import { toShopCurrency } from "@/lib/money/money";
import { uuidParam } from "@/lib/platform/uuid";
import type { EmbedWidget } from "@/lib/public-site/embed-routes";
import {
  publicCoursePath,
  publicCoursesPath,
  publicReviewsPath,
  publicSchedulePath,
  publicTripPath,
} from "@/lib/public-site/public-routes";
import { formatMoneyScanned, formatShortDate, formatTimeRangeTz } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import {
  courseTotalCents,
  perDiverBookingPriceCents,
  resolveCourseContentDepths,
} from "@/lib/training/courses";
import { acceptsNewDivers, capacityLabel, seatsOnSale } from "@/lib/trips/trips";
import { DepartureCard } from "./DepartureCard";

/** How many diver quotes the reviews widget carries before it hands over to the archive. */
const WIDGET_QUOTES = 3;

/** How many courses the courses widget lists before it hands over to the catalog. */
const WIDGET_COURSES = 6;

/** What every widget reads: the shop, its reader, and where its links lead. */
export type WidgetView = {
  db: AppDb;
  shop: NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;
  locale: DiverLocale;
  t: DiverTranslator;
  origin: string;
  now: Date;
  boatName: Map<string, string>;
};

/** The widget's content; null when it has nothing to say and the frame should close up. */
export function widgetBody(widget: EmbedWidget, showId: string | null, view: WidgetView) {
  if (widget === "reviews") return reviewsBody(view);
  if (widget === "departure") return departureBody(showId, view);
  if (widget === "courses") return coursesBody(showId, view);
  return gridBody(view);
}

function money(cents: number | null, { shop, locale }: WidgetView) {
  return cents === null ? null : formatMoneyScanned(cents, toShopCurrency(shop.currency), locale);
}

// **One agency's ladder, as the catalog opens.** The public courses page shows one agency at a
// time and opens on the first; a frame that printed every agency's Open Water, Advanced and
// Rescue flat was a 60-card wall on the shop's own homepage.
async function activeCourses(scope: "primary" | "all", { db, shop, locale, t }: WidgetView) {
  // `{depth18}` markers in the shop's own course prose resolve into the shop's unit before a card
  // reads a field, the same one-shot pass the course catalog makes (src/lib/training/courses.ts).
  const depthFormat = courseDepthFormat(t, shop.depthUnit);
  const agency = scope === "primary" ? (await activeCourseAgencies(db, shop.id))[0] : undefined;
  return (await listActiveCourses(db, shop.id, agency ? { agency } : {})).map((course) =>
    resolveCourseContentDepths(withLocalizedTemplateCopy(course, locale), depthFormat),
  );
}

// What the diver is asked for at enrollment, fee and eLearning together, the number the course
// page itself prints.
function coursePrice(course: Parameters<typeof courseTotalCents>[0], view: WidgetView) {
  return money(courseTotalCents(course), view);
}

type BoardPage = Awaited<ReturnType<typeof pagedUpcomingTripsWithCounts>>;
type ReadTrip = Awaited<ReturnType<typeof getTripWithBooked>>;
type WidgetTrip = NonNullable<ReadTrip> | BoardPage["trips"][number];

function unavailableReason(trip: WidgetTrip, now: Date, t: DiverTranslator) {
  if (acceptsNewDivers(trip, now)) return null;
  if (trip.status === "cancelled") return t("booking.cancelledHeading");
  if (trip.conditionsHold) return t("trip.conditionsHoldHeading");
  return t("booking.sailedHeading");
}

function WidgetDeparture({ trip, view }: { trip: WidgetTrip; view: WidgetView }) {
  const { shop, locale, t, origin, now, boatName } = view;
  const tz = shop.timezone;
  // The day and the time *range*, in the trip page's own words and zone
  //: "Sat, Oct 24 · 1:30 PM – 5:00 PM EDT".
  const when = `${formatShortDate(trip.startsAt, locale, tz)} · ${formatTimeRangeTz(trip.startsAt, trip.endsAt, locale, tz)}`;
  // Seats on sale under the boat's certificate, never the stated capacity.
  const seats = capacityLabel(seatsOnSale(trip));

  return (
    <DepartureCard
      title={trip.title}
      when={when}
      site={
        [trip.diveSite?.name, trip.boatId ? boatName.get(trip.boatId) : null]
          .filter(Boolean)
          .join(" · ") || null
      }
      price={money(perDiverBookingPriceCents(trip, trip.course), view)}
      seats={
        seats.kind === "full"
          ? { text: t("fallback.full"), full: true }
          : { text: t("fallback.spotsLeft", { count: seats.remaining }), full: false }
      }
      href={`${origin}${publicTripPath(shop.slug, trip.id)}#book`}
      waitlist={shop.waitlistEnabled}
      unavailable={unavailableReason(trip, now, t)}
      scheduleHref={`${origin}${publicSchedulePath(shop.slug)}`}
      t={t}
    />
  );
}

async function reviewsBody({ db, shop, locale, t, origin }: WidgetView) {
  const tz = shop.timezone;
  // **The archive's rules, framed.** Only what the public archive already shows: published,
  // moderated reviews with words, signed "Marta R." (`reviewerDisplayName`), and nothing at all
  // from a shop that switched reviews off (ADR 20261005-optional-shop-features).
  const [aggregate, reviewPage] = shop.reviewsEnabled
    ? await Promise.all([
        getShopReviewAggregate(db, shop.id),
        listPublishedShopReviewsPage(db, shop.id, { limit: WIDGET_QUOTES }),
      ])
    : [null, null];
  // **Quiet below the shelf's own threshold.** The storefront's shelf renders nothing until a
  // rating is published, because an empty "no reviews yet" panel reads as a warning; on someone
  // else's page it would read worse.
  if (!aggregate || aggregate.average === null || aggregate.count === 0) {
    return null;
  }
  const average = aggregate.average;
  return (
    <section aria-label={t("reviews.sectionTitle")}>
      <div className="flex items-center justify-between gap-x-4">
        <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          <StarRating
            rating={Math.round(average)}
            label={t("reviews.ratingOption", { rating: Math.round(average) })}
            tone="accent"
            className="text-base"
          />
          <span className="text-base font-semibold text-foreground tabular-nums">
            {cachedFormatter("num", Intl.NumberFormat, locale, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }).format(average)}
          </span>
          <span className="tabular-nums">
            {reviewPage && reviewPage.total > 0
              ? t("reviews.ratingsAndReviews", {
                  ratings: aggregate.count,
                  reviews: reviewPage.total,
                })
              : t("reviews.ratingsCount", { count: aggregate.count })}
          </span>
        </p>
        <Link
          href={`${origin}${publicReviewsPath(shop.slug)}`}
          target="_top"
          className={`${buttonClass({ variant: "secondary", size: "sm" })} shrink-0`}
        >
          {t("reviews.allTitle")}
        </Link>
      </div>
      <ReviewLedger
        reviews={reviewPage?.reviews ?? []}
        // No trip titles on a third-party page: a private charter's name is not the shop's to
        // publish, and `fetchPublicReviewRows` withholds it anyway.
        showTrip={false}
        locale={locale}
        timezone={tz}
        t={t}
      />
    </section>
  );
}

async function departureBody(showId: string | null, view: WidgetView) {
  const { db, shop } = view;
  // A malformed id names no trip: the same 404, without asking a uuid column.
  const tripId = uuidParam(showId);
  const trip = tripId ? await getTripWithBooked(db, shop.id, tripId) : null;
  if (!trip || trip.isPrivate) notFound();
  return <WidgetDeparture trip={trip} view={view} />;
}

async function coursesBody(showId: string | null, view: WidgetView) {
  const { shop, t, origin } = view;
  const active = await activeCourses(showId ? "all" : "primary", view);
  // **One course, or the catalogue** (ADR 20260901-diveday-reimagined, decision 2).
  const courses = showId
    ? active.filter((course) => course.slug === showId)
    : active.slice(0, WIDGET_COURSES);
  if (showId && courses.length === 0) notFound();
  const moreCourses = !showId && active.length > courses.length;
  return (
    <section>
      <ul className="divide-y divide-border rounded-panel border border-border bg-surface shadow-bed">
        {courses.map((course) => (
          <li
            key={course.id}
            className="flex min-h-14 items-center justify-between gap-3 px-4 py-3"
          >
            <div className="min-w-0">
              <p className="font-brand-display font-semibold">{course.title}</p>
              {course.summary ? (
                <p className="line-clamp-2 text-sm text-muted sm:line-clamp-1">{course.summary}</p>
              ) : null}
              {course.durationText ? (
                <p className="text-xs text-muted">{course.durationText}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {coursePrice(course, view) ? (
                <span className="font-semibold tabular-nums">{coursePrice(course, view)}</span>
              ) : null}
              <Link
                href={`${origin}${publicCoursePath(shop.slug, course.slug)}`}
                target="_top"
                className={buttonClass({ size: "sm" })}
              >
                {t("embed.enrol")}
              </Link>
            </div>
          </li>
        ))}
      </ul>
      {moreCourses ? (
        <p className="mt-3 text-end">
          <Link
            href={`${origin}${publicCoursesPath(shop.slug)}`}
            target="_top"
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("courses.shelf.allCourses")}
          </Link>
        </p>
      ) : null}
    </section>
  );
}

async function gridBody(view: WidgetView) {
  const { db, shop, t, origin, now } = view;
  const [{ trips }, courses] = await Promise.all([
    pagedUpcomingTripsWithCounts(db, shop.id, { now, limit: 6, publicOnly: true }),
    shop.coursesEnabled ? activeCourses("primary", view) : [],
  ]);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {trips.map((trip) => (
        <WidgetDeparture key={trip.id} trip={trip} view={view} />
      ))}
      {courses.slice(0, 3).map((course) => (
        <article
          key={course.id}
          className="flex flex-col gap-2 rounded-panel border border-border bg-surface p-4 shadow-bed"
        >
          <h2 className="font-brand-display text-base font-semibold">{course.title}</h2>
          {course.summary ? (
            <p className="line-clamp-2 text-sm text-muted">{course.summary}</p>
          ) : null}
          <div className="mt-auto flex items-center justify-between gap-3 pt-2">
            <span className="font-semibold tabular-nums">{coursePrice(course, view) ?? ""}</span>
            <Link
              href={`${origin}${publicCoursePath(shop.slug, course.slug)}`}
              target="_top"
              className={buttonClass({ size: "sm" })}
            >
              {t("embed.enrol")}
            </Link>
          </div>
        </article>
      ))}
    </div>
  );
}
