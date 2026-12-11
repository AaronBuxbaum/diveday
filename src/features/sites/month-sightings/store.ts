import { and, eq, isNull, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import {
  executedDives,
  type TripRows,
  tripSightings,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { livePublicTripForShop, notRehearsal } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { type MonthSightings, type MonthSpeciesTally, rankMonthSightings } from "./rules";

/**
 * **What this shop's crews have logged in the current calendar month, across
 * every season** (batch 4, K4; the arithmetic is `src/features/sites/month-sightings/rules.ts`).
 *
 * "The month" is the shop's own: a departure counts toward March when it left
 * in March on the shop's clock, whatever the server's timezone. Only
 * departures that have already left count, so a planned trip tomorrow adds
 * nothing to the evidence.
 *
 * **The denominator is every departure in that month that left a record** —
 * a dive in the crew's log, or a sighting. A quiet day writes nothing, so
 * counting only the departures with a sighting would make every species look
 * like it turned up every time; counting every scheduled departure would make
 * a shop whose crews rarely log read as a dead reef. Same rule, and the same
 * reasoning, as `siteSightings`.
 *
 * Deleted departures and rehearsals are not evidence of anything, and a
 * private charter is the client's day, not the storefront's.
 */
export async function monthSightings(
  db: DbExecutor,
  shopId: string,
  timeZone: string,
  now: Date = nowDate(),
): Promise<MonthSightings | null> {
  const month = utcToWallTime(now, timeZone).month;
  const inMonth = (trip: TripRows) =>
    sql`extract(month from ${trip.startsAt} at time zone ${timeZone}) = ${month}`;
  const sailed = (trip: TripRows) => lt(trip.startsAt, now);

  const [logged, tapped, tallies] = await queryAll(db, [
    () =>
      db
        .selectDistinct({ tripId: executedDives.tripId })
        .from(executedDives)
        .innerJoin(trips, eq(trips.id, executedDives.tripId))
        .where(
          and(
            eq(executedDives.shopId, shopId),
            isNull(executedDives.deletedAt),
            livePublicTripForShop(trips, shopId),
            notRehearsal(trips),
            sailed(trips),
            inMonth(trips),
          ),
        ),
    () =>
      db
        .selectDistinct({ tripId: tripSightings.tripId })
        .from(tripSightings)
        .innerJoin(trips, eq(trips.id, tripSightings.tripId))
        .where(
          and(
            eq(tripSightings.shopId, shopId),
            isNull(tripSightings.deletedAt),
            livePublicTripForShop(trips, shopId),
            notRehearsal(trips),
            sailed(trips),
            inMonth(trips),
          ),
        ),
    () =>
      db
        .select({
          speciesSlug: tripSightings.speciesSlug,
          trips: sql<number>`count(distinct ${tripSightings.tripId})::int`,
        })
        .from(tripSightings)
        .innerJoin(
          tripsWithDeleted,
          and(eq(tripsWithDeleted.id, tripSightings.tripId), isNull(tripsWithDeleted.deletedAt)),
        )
        .where(
          and(
            eq(tripSightings.shopId, shopId),
            isNull(tripSightings.customName),
            isNull(tripSightings.deletedAt),
            livePublicTripForShop(tripsWithDeleted, shopId),
            notRehearsal(tripsWithDeleted),
            sailed(tripsWithDeleted),
            inMonth(tripsWithDeleted),
          ),
        )
        .groupBy(tripSightings.speciesSlug),
  ]);

  const recorded = new Set([...logged, ...tapped].map((row) => row.tripId));
  return rankMonthSightings({
    month,
    trips: recorded.size,
    tallies: tallies.map(
      (row): MonthSpeciesTally => ({ speciesSlug: row.speciesSlug, trips: Number(row.trips) }),
    ),
  });
}
