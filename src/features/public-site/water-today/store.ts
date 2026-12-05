import { and, between } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { shops as shopsTable } from "@/db/schema";
import { listedShopScope } from "@/db/shop-setup/shops";
import { pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { readMorningReport } from "@/features/public-site/morning-report";
import { areaBox, isInsideArea, type WaterArea } from "@/features/public-site/water-areas";
import { fetchTidePredictions } from "@/features/sites/tide-predictions";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import {
  type AutomatedMarineForecast,
  fetchAutomatedMarineForecast,
  fixtureMarineForecast,
} from "@/lib/sites/marine-forecast";
import type { TidePrediction } from "@/lib/sites/tides";
import {
  type CalendarDate,
  calendarDateInTimezone,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { shopDayBounds } from "@/lib/time/zoned";
import {
  type AreaCatalogSite,
  type AreaCrewReport,
  type AreaOpenBoat,
  areaBoats,
  areaReports,
  catalogSitesIn,
  forecastHourFor,
  turnsOnDay,
} from "./rules";

/** Where the numbers come from. Injected so a test never reaches a provider. */
export type WaterReaders = {
  forecast: (area: WaterArea, at: Date) => Promise<AutomatedMarineForecast | null>;
  tides: (stationId: string, day: CalendarDate) => Promise<TidePrediction[] | null>;
};

/**
 * The live readers, each behind its provider's in-process cache, so a busy
 * page asks Open-Meteo once every few minutes and NOAA twice a day. The e2e
 * fleet and an offline dev server read the fixture forecast instead.
 */
export const LIVE_WATER_READERS: WaterReaders = {
  forecast: (area, at) =>
    runtimeMode().syntheticFixtures
      ? Promise.resolve(fixtureMarineForecast(at))
      : fetchAutomatedMarineForecast(area.point, at).catch(() => null),
  tides: (stationId, day) => fetchTidePredictions(stationId, day).catch(() => null),
};

export type WaterToday = {
  today: CalendarDate;
  /** The hour the forecast numbers are for. */
  forecastAt: Date;
  forecast: AutomatedMarineForecast | null;
  tides: TidePrediction[];
  reports: AreaCrewReport[];
  /** Today's boats with space, or tomorrow's when today has none. */
  boats: { day: "today" | "tomorrow"; list: AreaOpenBoat[] };
  sites: AreaCatalogSite[];
};

/**
 * The listed shops whose pin falls inside a latitude and longitude box, for an
 * area page of The water today to narrow by distance. Listed only
 * (`listedShopScope`): a demo or a shop that said no to search is never shown
 * beside other shops.
 */
async function listListedShopsInBox(
  db: AppDb,
  box: { minLatitude: number; maxLatitude: number; minLongitude: number; maxLongitude: number },
): Promise<
  {
    id: string;
    slug: string;
    name: string;
    timezone: string;
    latitude: number;
    longitude: number;
    morningReportEnabled: boolean;
  }[]
> {
  const rows = await db
    .select({
      id: shopsTable.id,
      slug: shopsTable.slug,
      name: shopsTable.name,
      timezone: shopsTable.timezone,
      latitude: shopsTable.latitude,
      longitude: shopsTable.longitude,
      morningReportEnabled: shopsTable.morningReportEnabled,
    })
    .from(shopsTable)
    .where(
      and(
        listedShopScope(db),
        between(shopsTable.latitude, box.minLatitude, box.maxLatitude),
        between(shopsTable.longitude, box.minLongitude, box.maxLongitude),
      ),
    )
    .orderBy(shopsTable.name);
  return rows.flatMap((row) =>
    row.latitude === null || row.longitude === null
      ? []
      : [{ ...row, latitude: row.latitude, longitude: row.longitude }],
  );
}

const BOATS_PER_SHOP = 3;

async function openBoats(
  db: AppDb,
  shops: { id: string; slug: string; name: string }[],
  window: { from: Date; to: Date },
  now: Date,
): Promise<AreaOpenBoat[]> {
  const perShop = await Promise.all(
    shops.map(async (shop) => {
      const { trips } = await pagedUpcomingTripsWithCounts(db, shop.id, {
        limit: BOATS_PER_SHOP,
        hasSpace: true,
        publicOnly: true,
        tripType: "fun_dive",
        notHeld: true,
        from: window.from,
        monthEnd: window.to,
        now,
      });
      return trips.map((trip) => ({
        shopSlug: shop.slug,
        shopName: shop.name,
        tripId: trip.id,
        title: trip.title,
        startsAt: trip.startsAt,
        seatsLeft: Math.max(0, trip.sellableCapacity - trip.booked),
      }));
    }),
  );
  return areaBoats(perShop.flat());
}

/**
 * Everything one area page shows. The shops it reads are the listed ones
 * inside the area, and from each only what that shop already publishes on its
 * own pages: public departures with seats, and its Morning Report when that
 * switch is on.
 */
export async function readWaterToday(
  db: AppDb,
  input: { area: WaterArea; now: Date; readers?: WaterReaders },
): Promise<WaterToday> {
  const { area, now } = input;
  const readers = input.readers ?? LIVE_WATER_READERS;
  const timeZone = area.timeZone;
  const today = calendarDateInTimezone(now, timeZone);
  const yesterday = shiftCalendarDate(today, -1);
  const forecastAt = forecastHourFor(now, timeZone);

  const [forecast, predictions, candidates] = await Promise.all([
    readers.forecast(area, forecastAt).catch(() => null),
    area.tideStationId ? readers.tides(area.tideStationId, today).catch(() => null) : null,
    listListedShopsInBox(db, areaBox(area)),
  ]);
  const shops = candidates.filter((shop) => isInsideArea(area, shop));

  const reportShops = shops.filter((shop) => shop.morningReportEnabled);
  const reports = (
    await Promise.all(
      reportShops.map(async (shop) => {
        const report = await readMorningReport(db, {
          shopId: shop.id,
          timeZone: shop.timezone,
          now,
        });
        const day = report.days.find((entry) => entry.date === yesterday);
        return (day?.dives ?? []).map((dive) => ({
          shopSlug: shop.slug,
          shopName: shop.name,
          siteName: dive.siteName,
          visibility: dive.visibility,
          current: dive.current,
          at: dive.at,
        }));
      }),
    )
  ).flat();

  const todayBounds = shopDayBounds(now, timeZone);
  let boats: WaterToday["boats"] = {
    day: "today",
    list: await openBoats(db, shops, { from: now, to: todayBounds.to }, now),
  };
  if (boats.list.length === 0) {
    const tomorrow = shopDayBounds(todayBounds.to, timeZone);
    boats = { day: "tomorrow", list: await openBoats(db, shops, tomorrow, now) };
  }

  return {
    today,
    forecastAt,
    forecast,
    tides: turnsOnDay(predictions, today, timeZone),
    reports: areaReports(reports),
    boats,
    sites: catalogSitesIn(area),
  };
}
