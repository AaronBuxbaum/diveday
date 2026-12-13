import { and, asc, count, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, diveSites, tripsWithDeleted } from "@/db/schema";
import { sellableSeats } from "@/lib/safety/boat-safety";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { tripPrimarySiteId } from "./trip-primary-site";
import { notRehearsal } from "./trips-live";
import {
  liveBookingJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
  tripSellableSeatsSql,
} from "./trips-queries";
import { hasSpaceHaving } from "./trips-upcoming";

/**
 * The sessions a public course page offers to book. Seats left comes from the
 * same booked-count shape the schedule uses, so a full session reads as full
 * here too rather than sending a diver to a dead end.
 */
export async function listUpcomingSessionsForCourse(
  db: AppDb,
  shopId: string,
  courseId: string,
  now: Date = nowDate(),
) {
  const rows = await db
    .select({
      trip: tripsWithDeleted,
      // The session's site, named on its row as plain text; a deleted site
      // names nothing.
      siteName: diveSites.name,
      booked: count(bookings.id),
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .leftJoin(
      diveSites,
      and(
        eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)),
        eq(diveSites.shopId, tripsWithDeleted.shopId),
        isNull(diveSites.deletedAt),
      ),
    )
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.courseId, courseId),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(tripsWithDeleted.isPrivate, false),
        gte(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    )
    .groupBy(tripsWithDeleted.id, diveSites.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  // A diver-only read: `capacity` here is the seats on sale.
  return rows.map(
    ({ trip, siteName, booked, certifiedPassengers, boatCapacity, assignedCrewCount }) => ({
      ...trip,
      siteName,
      capacity: sellableSeats(trip.capacity, certifiedPassengers, boatCapacity, assignedCrewCount),
      booked,
    }),
  );
}

/**
 * **Who is asking when this course next runs.** There are two honest answers
 * and they are not the same date.
 *
 * - `"storefront"` — what a diver may book: live, scheduled, **public**, not a
 *   rehearsal, not on a conditions hold, **with a seat left**, within the
 *   hour's late-arrival buffer. Every such session is in
 *   {@link listUpcomingSessionsForCourse}'s scope, so the shelf never promises
 *   a date the course page then lacks (dive-domain review r4-4, F3).
 * - `"shop"` — what the shop has on its own books, private sessions included.
 *   A course booked out to one family is scheduled; telling the staff who
 *   scheduled it that it is not would be a lie about their own week.
 *
 * No default. A caller that does not say which it means is asking a question
 * with two answers, and the wrong one is silent either way — the storefront
 * would advertise a session nobody may book, or the roster would report a
 * course as unscheduled on the morning it runs.
 */
export type CourseSessionScope = "storefront" | "shop";

/**
 * The next scheduled session per course — one query for a page of them, rather
 * than {@link listUpcomingSessionsForCourse} once per course.
 *
 * Built for the storefront's courses shelf (Harbor — ADR
 * 20260901-diveday-reimagined: the board draws "Starts Sep 7" under a card),
 * and read by the staff roster too, which is why the scope is stated rather
 * than assumed (ADR 20260919-one-idea, decision I · Tide, slice 23g — "a
 * course is sessions on days").
 */
export async function nextSessionStartByCourse(
  db: AppDb,
  shopId: string,
  courseIds: readonly string[],
  scope: CourseSessionScope,
  now: Date = nowDate(),
): Promise<Map<string, Date>> {
  if (courseIds.length === 0) return new Map();
  if (scope === "storefront") return nextSellableSessionByCourse(db, shopId, courseIds, now);
  const rows = await db
    .select({
      courseId: tripsWithDeleted.courseId,
      startsAt: sql<Date>`min(${tripsWithDeleted.startsAt})`,
    })
    .from(tripsWithDeleted)
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          inArray(tripsWithDeleted.courseId, [...courseIds]),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.courseId);
  return new Map(
    rows.flatMap((row) => (row.courseId ? [[row.courseId, new Date(row.startsAt)] as const] : [])),
  );
}

/**
 * The storefront's answer: the first session a diver could book today, so a
 * catalog row's "Next Sat, Oct 24" never names one they open to find full
 * (dive-domain review r4-4, F3). Public, never a rehearsal, not on a
 * conditions hold, and with a seat left under the same `having` the board's
 * `hasSpace` uses; a course with none of those has no key, and the catalog
 * asks for a date instead.
 */
async function nextSellableSessionByCourse(
  db: AppDb,
  shopId: string,
  courseIds: readonly string[],
  now: Date,
): Promise<Map<string, Date>> {
  const rows = await db
    .select({ courseId: tripsWithDeleted.courseId, startsAt: tripsWithDeleted.startsAt })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        notRehearsal(tripsWithDeleted),
        eq(tripsWithDeleted.shopId, shopId),
        inArray(tripsWithDeleted.courseId, [...courseIds]),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(tripsWithDeleted.isPrivate, false),
        eq(tripsWithDeleted.conditionsHold, false),
        gte(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .having(hasSpaceHaving(true))
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  const next = new Map<string, Date>();
  for (const row of rows) {
    if (row.courseId && !next.has(row.courseId)) next.set(row.courseId, row.startsAt);
  }
  return next;
}

/** Up to three bookable dates per course, in one read for the whole catalog. */
export async function upcomingSessionsByCourse(
  db: AppDb,
  shopId: string,
  courseIds: readonly string[],
  now: Date = nowDate(),
): Promise<Map<string, { id: string; startsAt: Date; seatsLeft: number }[]>> {
  if (courseIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      courseId: tripsWithDeleted.courseId,
      startsAt: tripsWithDeleted.startsAt,
      seatsLeft:
        sql<number>`${tripSellableSeatsSql(tripsWithDeleted)} - count(${bookings.id})`.mapWith(
          Number,
        ),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        notRehearsal(tripsWithDeleted),
        eq(tripsWithDeleted.shopId, shopId),
        inArray(tripsWithDeleted.courseId, [...courseIds]),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(tripsWithDeleted.isPrivate, false),
        eq(tripsWithDeleted.conditionsHold, false),
        gte(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .having(hasSpaceHaving(true))
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  const result = new Map<string, { id: string; startsAt: Date; seatsLeft: number }[]>();
  for (const row of rows) {
    if (!row.courseId) continue;
    const sessions = result.get(row.courseId) ?? [];
    if (sessions.length < 3)
      sessions.push({ id: row.id, startsAt: row.startsAt, seatsLeft: row.seatsLeft });
    result.set(row.courseId, sessions);
  }
  return result;
}
