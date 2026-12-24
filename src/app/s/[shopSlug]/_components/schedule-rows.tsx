import type { upcomingSessionsByCourse } from "@/db/trips/trips";
import { type listShelfCourses, SHELF_COURSE_COUNT } from "@/features/training/courses";
import type { listTripLenses } from "@/features/trips/trip-lenses";
import type { DiverTranslator } from "@/i18n/messages";
import { tripRequirementMarkers } from "@/i18n/readiness-labels";
import { courseDepthFormat } from "@/i18n/unit-labels";
import type { ShopCurrency } from "@/lib/money/money";
import { embedTripPath } from "@/lib/public-site/embed-routes";
import { publicCoursePath } from "@/lib/public-site/public-routes";
import type { DepthUnit } from "@/lib/sites/depth-units";
import type { SiteSightings } from "@/lib/sites/sightings";
import type { TemperatureUnit } from "@/lib/sites/temperature-units";
import {
  formatDayParts,
  formatMoneyScanned,
  formatShortDate,
  formatTimeRange,
} from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import {
  courseTotalCents,
  perDiverBookingPriceCents,
  resolveCourseDepths,
  resolveImageAlt,
} from "@/lib/training/courses";
import { spotsRemaining } from "@/lib/trips/trips";
import type { listedDepartureSummaries } from "./schedule-reads";
import { scheduleRowFact } from "./schedule-row-facts";
import {
  type RequirementsByTrip,
  scheduleSeatState,
  scheduleTripHref,
  type UpcomingTrips,
} from "./schedule-view";
import type { WeekLedgerRow } from "./WeekLedger";

/**
 * **One meta line per row.** Where it goes, what it asks of you, and — for a course session — which
 * course it belongs to.
 */
/**
 * A departure's per-seat price as a schedule row shows it: the booking's own figure, so a course
 * session reads the course total the booking charges and never the trip row's price
 * (H-20261014-course-session-price).
 */
export function seatPriceLabel(
  trip: Parameters<typeof perDiverBookingPriceCents>[0] & {
    course: Parameters<typeof perDiverBookingPriceCents>[1];
  },
  currency: string,
  locale: string,
): string | null {
  const cents = perDiverBookingPriceCents(trip, trip.course);
  return cents !== null ? formatMoneyScanned(cents, currency, locale) : null;
}

export function weekLedgerRows({
  listedTrips,
  facts,
  lenses,
  diveSitesByTrip,
  requirementsByTrip,
  aboveStatedLevel,
  dayKeyOf,
  shopSlug,
  isEmbed = false,
  partySize = 1,
  timezone,
  currency,
  locale,
  t,
}: {
  listedTrips: UpcomingTrips;
  facts:
    | {
        now: Date;
        shop: { depthUnit: DepthUnit; temperatureUnit?: TemperatureUnit | null };
        sightings: ReadonlyMap<string, SiteSightings>;
      }
    | undefined;
  lenses: Awaited<ReturnType<typeof listTripLenses>>;
  diveSitesByTrip: Awaited<ReturnType<typeof listedDepartureSummaries>>[0];
  requirementsByTrip: RequirementsByTrip;
  /** The departures that ask for more than the reader said they hold. */
  aboveStatedLevel: Set<string>;
  /** The shop-local calendar day a departure falls on (`scheduleDayWords`). */
  dayKeyOf: (date: Date) => string;
  shopSlug: string;
  /** The framed schedule's rows open the framed trip page (`embed/trip/<id>`). */
  isEmbed?: boolean;
  partySize?: number;
  timezone: string;
  currency: ShopCurrency;
  locale: string;
  t: DiverTranslator;
}): WeekLedgerRow[] {
  const lensById = new Map(lenses.map((entry) => [entry.id, entry.name]));
  // The sighting sentences already on rows above, so a list does not say the
  // same thing under every boat.
  const shownFacts = new Map<string, number>();
  return listedTrips.map((trip) => {
    const diveSites = diveSitesByTrip.get(trip.id) ?? { sites: [], undecidedDives: 0 };
    // The title already naming every site with nothing left to confirm is the
    // title restated, and stays off the row (principle 9).
    const siteLineEarnsItsPlace =
      diveSites.sites.length > 0 &&
      !(
        diveSites.undecidedDives === 0 &&
        diveSites.sites.every((site) => trip.title.toLowerCase().includes(site.name.toLowerCase()))
      );
    // Course sessions are left out for the same reason the trip page leaves
    // them out: a course exists to create the certification, so repeating the
    // site's demand here would read as a bar on the very students it is for.
    const requirement = trip.course ? null : (requirementsByTrip.get(trip.id) ?? null);
    const seats = scheduleSeatState(t, trip);
    const departed = facts ? trip.startsAt.getTime() <= facts.now.getTime() : false;
    // A boat with no seats says "Full" whatever the party; the party is named
    // only beside a real seat count it does not fit.
    const capacityText = departed
      ? t("booking.sailedHeading")
      : !isEmbed && seats.tone !== "full" && spotsRemaining(trip) < partySize
        ? t("schedule.filters.partySeats", {
            count: spotsRemaining(trip),
            party: partySize,
          })
        : seats.text;
    return {
      id: trip.id,
      dayKey: dayKeyOf(trip.startsAt),
      dayParts: formatDayParts(trip.startsAt, locale, timezone),
      href: isEmbed
        ? embedTripPath(shopSlug, trip.id)
        : scheduleTripHref(shopSlug, trip.id, partySize),
      linkLabel: t("schedule.tripCardLabel", {
        when: `${formatShortDate(trip.startsAt, locale, timezone)} · ${formatTimeRange(trip.startsAt, trip.endsAt, locale, timezone)}`,
        trip: trip.title,
        capacity: capacityText,
      }),
      timeRange: formatTimeRange(trip.startsAt, trip.endsAt, locale, timezone),
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      title: trip.title,
      photoUrl: !isEmbed ? (trip.diveSite?.imageUrls?.[0] ?? null) : null,
      fact:
        !isEmbed && facts
          ? scheduleRowFact(
              trip,
              trip.diveSite ? facts.sightings.get(trip.diveSite.id) : undefined,
              { ...facts, t, shown: shownFacts },
            )
          : null,
      lens: trip.lensId ? (lensById.get(trip.lensId) ?? null) : null,
      course: trip.course
        ? {
            label: t("schedule.courseSession"),
            title: trip.course.title,
            href: publicCoursePath(shopSlug, trip.course.slug),
          }
        : null,
      site: siteLineEarnsItsPlace ? (
        <>
          {cachedListFormat(locale, { type: "conjunction" }).format(
            diveSites.sites.map((site) => site.name),
          )}
          {diveSites.undecidedDives > 0
            ? ` · ${t("schedule.moreDivesToConfirm", { count: diveSites.undecidedDives })}`
            : null}
        </>
      ) : null,
      requirements: requirement ? tripRequirementMarkers(t, requirement) : [],
      // Marked, never removed, unless the reader asked for the shorter list
      // — and the word is what gives the dimming a name.
      aboveLevel: aboveStatedLevel.has(trip.id) ? t("schedule.filters.aboveLevelChip") : null,
      insufficientSeats: !isEmbed && spotsRemaining(trip) < partySize,
      capacityText,
      departed,
      capacityTone: departed ? "full" : seats.tone,
      // A course session reads the course total the booking charges, never
      // the trip row's own figure (H-20261014-course-session-price).
      price: seatPriceLabel(trip, currency, locale),
    };
  });
}

/**
 * The shelf takes the first three rungs in progression order; "All courses" is the rest
 * (`listShelfCourses` reads only those three, and only the columns a card draws).
 */
export function shelfCourseCards({
  activeCourses,
  shelfNextStarts,
  shop,
  shopSlug,
  currency,
  locale,
  t,
}: {
  activeCourses: Awaited<ReturnType<typeof listShelfCourses>>;
  shelfNextStarts: Awaited<ReturnType<typeof upcomingSessionsByCourse>>;
  shop: {
    depthUnit: Parameters<typeof courseDepthFormat>[1];
    timezone: string;
    coursesEnabled: boolean;
  };
  shopSlug: string;
  currency: ShopCurrency;
  locale: string;
  t: DiverTranslator;
}) {
  // Courses switched off on the Features page: no shelf.
  if (!shop.coursesEnabled) return [];
  const depthFormat = courseDepthFormat(t, shop.depthUnit);
  const resolve = (text: string | null) =>
    text === null ? null : resolveCourseDepths(text, depthFormat);
  return activeCourses.slice(0, SHELF_COURSE_COUNT).map((course) => {
    const total = courseTotalCents(course);
    return {
      sessions: shelfNextStarts.get(course.id) ?? [],
      duration: resolve(course.durationText),
      id: course.id,
      title: course.title,
      summary: resolve(course.summary),
      heroImageUrl: course.heroImageUrl,
      heroImageAlt: resolveImageAlt(
        course.heroImageAlt,
        t("course.photoAltFallback", { course: course.title, n: 1 }),
      ),
      href: publicCoursePath(shopSlug, course.slug),
      price: total !== null ? formatMoneyScanned(total, currency, locale) : null,
    };
  });
}
