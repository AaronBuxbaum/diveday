import { DIVE_SITE_TEMPLATES } from "@/content/dive-site-templates";
import { isInsideArea, type WaterArea } from "@/features/public-site/water-areas";
import { distanceKm } from "@/lib/sites/geo";
import type { TidePrediction } from "@/lib/sites/tides";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";

/**
 * **The water today** (glossary): a public page per area with the numbers a
 * diver checks in the morning and what the area's boats wrote down yesterday.
 * Numbers and crew records only: nothing here, and no word the page adds, says
 * how good the diving will be.
 */

/** The hour boats are usually under way. Before it, the page reads the forecast for it. */
const MORNING_HOUR = 8;

/**
 * The hour the page reads the forecast for: now, or this morning's boat hour
 * when it is earlier than that, so a diver checking at six reads the water the
 * boats will meet rather than the dark.
 */
export function forecastHourFor(now: Date, timeZone: string): Date {
  const wall = utcToWallTime(now, timeZone);
  const morning = wallTimeToUtc({ ...wall, hour: MORNING_HOUR, minute: 0 }, timeZone);
  return now < morning ? morning : now;
}

/** The highs and lows that fall on one local day, in order. */
export function turnsOnDay(
  predictions: readonly TidePrediction[] | null,
  day: CalendarDate,
  timeZone: string,
): TidePrediction[] {
  if (!predictions) return [];
  return predictions
    .filter((turn) => calendarDateInTimezone(turn.at, timeZone) === day)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

export type AreaCatalogSite = {
  slug: string;
  name: string;
  depthMinMeters: number | null;
  maxDepthMeters: number | null;
  /** The catalog's own first sentence about the site. */
  line: string | null;
};

const MAX_CATALOG_SITES = 6;

function firstSentence(text: string | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  const end = trimmed.search(/[.!?](\s|$)/);
  return end === -1 ? trimmed : trimmed.slice(0, end + 1);
}

/** DiveDay's own catalog sites inside the area, nearest the area's point first. */
export function catalogSitesIn(area: WaterArea): AreaCatalogSite[] {
  return DIVE_SITE_TEMPLATES.flatMap((template) => {
    const { forecastLatitude: latitude, forecastLongitude: longitude } = template.briefing;
    if (latitude === undefined || longitude === undefined) return [];
    const point = { latitude, longitude };
    if (!isInsideArea(area, point)) return [];
    return [{ template, distance: distanceKm(area.point, point) }];
  })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_CATALOG_SITES)
    .map(({ template }) => ({
      slug: template.slug,
      name: template.briefing.name,
      depthMinMeters: template.briefing.depthMinMeters ?? null,
      maxDepthMeters: template.briefing.maxDepthMeters ?? null,
      line: firstSentence(template.briefing.description),
    }));
}

/** One crew record from yesterday, under the shop that wrote it. */
export type AreaCrewReport = {
  shopSlug: string;
  shopName: string;
  siteName: string | null;
  visibility: string | null;
  current: string | null;
  at: Date;
};

/** One public departure with open seats, linking to its shop's own trip page. */
export type AreaOpenBoat = {
  shopSlug: string;
  shopName: string;
  tripId: string;
  title: string;
  startsAt: Date;
  seatsLeft: number;
};

const MAX_REPORTS = 8;
const MAX_BOATS = 8;

/** Newest first, a few at most, so one busy shop cannot fill the section alone. */
export function areaReports(reports: readonly AreaCrewReport[]): AreaCrewReport[] {
  return [...reports].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, MAX_REPORTS);
}

/** Soonest first, a few at most. */
export function areaBoats(boats: readonly AreaOpenBoat[]): AreaOpenBoat[] {
  return [...boats]
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.title.localeCompare(b.title))
    .slice(0, MAX_BOATS);
}
