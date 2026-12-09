import { and, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { boats, diveSites, executedDives, trips } from "@/db/schema";
import {
  livePublicTripForShop,
  notRehearsal,
  pagedUpcomingTripsWithCounts,
} from "@/db/trips/trips";
import { observedWords } from "@/features/sites/site-history";
import { shiftInstantByCalendarDays, shopDayBounds } from "@/lib/time/zoned";
import { type MorningReportDay, morningReportDays } from "./rules";

/** How many of the shop's own days the page reaches back, today included. */
export const MORNING_REPORT_DAYS = 7;

/**
 * The next public fun dive not yet gone with a seat to sell, for the line under
 * the report: never a course session, and never a boat on a conditions hold,
 * whose seats are paused for the crew's call.
 */
export type NextOpenDeparture = { id: string; title: string; startsAt: Date; seatsLeft: number };

export type MorningReport = { days: MorningReportDay[]; next: NextOpenDeparture | null };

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
  const at =
    sql<Date>`coalesce(${executedDives.exitedAt}, ${executedDives.enteredAt}, ${trips.startsAt})`.mapWith(
      trips.startsAt,
    );
  const [rows, upcoming] = await Promise.all([
    db
      .select({
        tripId: executedDives.tripId,
        diveNumber: executedDives.diveNumber,
        at,
        siteName: diveSites.name,
        boatName: boats.name,
        conditions: executedDives.observedConditions,
        species: executedDives.observedSpeciesEntries,
      })
      .from(executedDives)
      .innerJoin(trips, eq(trips.id, executedDives.tripId))
      .leftJoin(diveSites, eq(diveSites.id, executedDives.actualSiteId))
      .leftJoin(boats, eq(boats.id, trips.boatId))
      .where(
        and(
          eq(executedDives.shopId, input.shopId),
          isNull(executedDives.deletedAt),
          livePublicTripForShop(input.shopId),
          notRehearsal(),
          gte(at, from),
          lte(at, input.now),
        ),
      )
      .orderBy(desc(at))
      .limit(60),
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
    days: morningReportDays(
      rows.map((row) => ({
        tripId: row.tripId,
        diveNumber: row.diveNumber,
        at: row.at,
        siteName: row.siteName,
        boatName: row.boatName,
        visibility: observedWords(row.conditions?.visibility),
        current: observedWords(row.conditions?.current),
        species: row.species ?? [],
      })),
      input.timeZone,
    ),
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
