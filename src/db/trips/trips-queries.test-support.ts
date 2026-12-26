import { and, asc, count, eq, getTableColumns, gte, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, courses, diveSites, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { tripPrimarySiteId } from "./trip-primary-site";
import {
  boardCourseColumns,
  boardDiveSiteColumns,
  type TripWithBookedCount,
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
  tripRosterDivers,
  tripRosterSize,
  withSellableCapacity,
} from "./trips-queries";

/**
 * Upcoming scheduled trips with their active-booking counts.
 * Cancelled bookings free the spot; every other status holds one.
 *
 * Test fixture: an unbounded whole-schedule read, kept out of product code (the board pages
 * with `pagedUpcomingTripsWithCounts`).
 */
export async function upcomingTripsWithCounts(
  db: AppDb,
  shopId: string,
  now: Date = nowDate(),
): Promise<TripWithBookedCount[]> {
  const rows = await db
    .select({
      trip: getTableColumns(tripsWithDeleted),
      course: boardCourseColumns,
      diveSite: boardDiveSiteColumns,
      booked: count(bookings.id),
      rosterSize: tripRosterSize(tripsWithDeleted),
      rosterDivers: tripRosterDivers(tripsWithDeleted),
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
    })
    .from(tripsWithDeleted)
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
    .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id, courses.id, diveSites.id)
    // The paged board's own order, so the two never disagree over same-minute boats.
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));

  return rows.map(
    ({
      trip,
      course,
      diveSite,
      booked,
      rosterSize,
      rosterDivers,
      certifiedPassengers,
      boatCapacity,
      assignedCrewCount,
    }) => ({
      ...withSellableCapacity(trip, certifiedPassengers, boatCapacity, assignedCrewCount),
      course,
      diveSite,
      booked,
      rosterSize,
      rosterDivers,
    }),
  );
}
