import { and, asc, count, eq, exists, gte, isNull, ne, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, includingRehearsals, tripDives, trips, tripsWithDeleted } from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import {
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips-queries";
import { sellableSeats } from "@/lib/safety/boat-safety";
import type { DiveMode } from "@/lib/sites/diver-planning";
import { nowDate } from "@/lib/time/clock";

export type UpcomingSiteTrip = {
  tripId: string;
  title: string;
  startsAt: Date;
  /** What the tide window needs to place the boat at this site (src/features/sites/departure-tides.ts). */
  plannedDives: number;
  diveMode: DiveMode;
};

/** Upcoming departures diving this site, through `trip_dives` (a trip can visit several sites). */
export async function listUpcomingTripsForSite(
  db: AppDb,
  shopId: string,
  diveSiteId: string,
  now: Date = nowDate(),
): Promise<UpcomingSiteTrip[]> {
  const rows = await includingRehearsals(
    db
      .selectDistinct({
        tripId: trips.id,
        title: trips.title,
        startsAt: trips.startsAt,
        plannedDives: trips.plannedDives,
        diveMode: trips.diveMode,
      })
      .from(tripDives)
      .innerJoin(trips, eq(trips.id, tripDives.tripId))
      .where(
        and(
          eq(tripDives.diveSiteId, diveSiteId),
          eq(trips.shopId, shopId),
          ne(trips.status, "cancelled"),
          gte(trips.startsAt, now),
        ),
      )
      .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id)),
    "the staff site page",
  );
  return rows;
}

/**
 * A departure a diver can still buy a seat on, as the public site page lists it.
 *
 * Why, at length: `docs/engineering/code-notes/db-sites-dive-sites.md`, "UpcomingSiteDeparture".
 */
export type UpcomingSiteDeparture = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  /** The seats on sale: the departure's own, capped at its boat's certificate. */
  capacity: number;
  booked: number;
};

export async function listUpcomingDeparturesForSite(
  db: AppDb,
  shopId: string,
  diveSiteId: string,
  now: Date = nowDate(),
): Promise<UpcomingSiteDeparture[]> {
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      capacity: tripsWithDeleted.capacity,
      booked: count(bookings.id),
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
    .where(
      and(
        and(
          notRehearsal(tripsWithDeleted),
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          eq(tripsWithDeleted.isPrivate, false),
          gte(tripsWithDeleted.startsAt, new Date(now.getTime() - 60 * 60 * 1000)),
          exists(
            db
              .select({ one: sql`1` })
              .from(includingRehearsals(tripDives, "asked only of a departure already kept"))
              .where(
                and(
                  eq(tripDives.tripId, tripsWithDeleted.id),
                  eq(tripDives.diveSiteId, diveSiteId),
                ),
              ),
          ),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  // A diver-only read: `capacity` here is the seats on sale.
  return rows.map(({ certifiedPassengers, ...row }) => ({
    ...row,
    capacity: sellableSeats(
      row.capacity,
      certifiedPassengers,
      row.boatCapacity,
      row.assignedCrewCount,
    ),
  }));
}
