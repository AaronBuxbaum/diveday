import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { boats, diveSites, executedDives, trips } from "@/db/schema";
import { notRehearsal, pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { observedWords } from "@/features/sites/site-history";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { shiftInstantByCalendarDays, shopDayBounds, shopDaysBounds } from "@/lib/time/zoned";
import { type MorningReportDay, type MorningReportDive, morningReportDays } from "./rules";

/** How many of the shop's own days the page reaches back, today included. */
const MORNING_REPORT_DAYS = 7;

/**
 * The next public fun dive not yet gone with a seat to sell, for the line under
 * the report: never a course session, and never a boat on a conditions hold,
 * whose seats are paused for the crew's call.
 */
type NextOpenDeparture = { id: string; title: string; startsAt: Date; seatsLeft: number };

export type MorningReport = { days: MorningReportDay[]; next: NextOpenDeparture | null };

const CREW_RECORDS_READ = 60;

function crewRecords(db: AppDb, shopIds: readonly string[], window: { from: Date; now: Date }) {
  const at =
    sql`coalesce(${executedDives.exitedAt}, ${executedDives.enteredAt}, ${trips.startsAt})`.mapWith(
      trips.startsAt,
    );
  return db
    .select({
      shopId: executedDives.shopId,
      tripId: executedDives.tripId,
      diveNumber: executedDives.diveNumber,
      at,
      siteName: diveSites.name,
      boatName: boats.name,
      conditions: executedDives.observedConditions,
      species: executedDives.observedSpeciesEntries,
    })
    .from(executedDives)
    .innerJoin(
      trips,
      and(eq(trips.id, executedDives.tripId), eq(trips.shopId, executedDives.shopId)),
    )
    .leftJoin(diveSites, eq(diveSites.id, executedDives.actualSiteId))
    .leftJoin(boats, eq(boats.id, trips.boatId))
    .where(
      and(
        inArray(executedDives.shopId, [...shopIds]),
        isNull(executedDives.deletedAt),
        eq(trips.isPrivate, false),
        notRehearsal(trips),
        gte(at, window.from),
        lte(at, window.now),
      ),
    )
    .orderBy(desc(at), asc(executedDives.diveNumber), asc(executedDives.id))
    .$dynamic();
}

function reportDive(row: Awaited<ReturnType<typeof crewRecords>>[number]): MorningReportDive {
  return {
    tripId: row.tripId,
    diveNumber: row.diveNumber,
    at: row.at,
    siteName: row.siteName,
    boatName: row.boatName,
    visibility: observedWords(row.conditions?.visibility),
    current: observedWords(row.conditions?.current),
    species: row.species ?? [],
  };
}

export async function readCrewReportsOn(
  db: AppDb,
  shops: readonly { id: string; timezone: string }[],
  input: { date: CalendarDate; now: Date },
): Promise<Map<string, MorningReportDive[]>> {
  if (shops.length === 0) return new Map();
  const starts = shops.map((shop) =>
    shopDaysBounds(input.date, input.date, shop.timezone).from.getTime(),
  );
  const rows = await crewRecords(
    db,
    shops.map((shop) => shop.id),
    { from: new Date(Math.min(...starts)), now: input.now },
  );
  const byShop = Map.groupBy(rows, (row) => row.shopId);
  return new Map(
    shops.map((shop) => {
      const newest = (byShop.get(shop.id) ?? []).slice(0, CREW_RECORDS_READ);
      const day = morningReportDays(newest.map(reportDive), shop.timezone).find(
        ({ date }) => date === input.date,
      );
      return [shop.id, day?.dives ?? []];
    }),
  );
}

/**
 * The week's crew records for one shop, and its next open departure. Only
 * public departures: a private charter's day is its group's. Only records of
 * dives already over by `now`.
 */
export async function readMorningReport(
  db: AppDb,
  input: { shopId: string; timeZone: string; now: Date },
): Promise<MorningReport> {
  const from = shiftInstantByCalendarDays(
    shopDayBounds(input.now, input.timeZone).from,
    -(MORNING_REPORT_DAYS - 1),
    input.timeZone,
  );
  const [rows, upcoming] = await Promise.all([
    crewRecords(db, [input.shopId], { from, now: input.now }).limit(CREW_RECORDS_READ),
    pagedUpcomingTripsWithCounts(db, input.shopId, {
      limit: 1,
      hasSpace: true,
      publicOnly: true,
      tripType: "fun_dive",
      notHeld: true,
      from: input.now,
      now: input.now,
    }),
  ]);
  const [next] = upcoming.trips;
  return {
    days: morningReportDays(rows.map(reportDive), input.timeZone),
    next: next
      ? {
          id: next.id,
          title: next.title,
          startsAt: next.startsAt,
          seatsLeft: Math.max(0, next.sellableCapacity - next.booked),
        }
      : null,
  };
}
