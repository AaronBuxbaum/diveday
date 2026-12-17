import { and, asc, desc, eq, gte, inArray, isNull, lt, max, notInArray, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookings, trips, tripsWithDeleted } from "@/db/schema/index";
import { notRehearsal, seatNotCancelled } from "@/db/trips/trips";
import { tripIdsNeverSentLastMinuteDeal } from "@/features/money/trip-promos";

import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { departuresWithEmptySeats, type OpenSeatsDebrief, openSeatsDebrief } from "./rules";

/** The db half of the open-seats debrief. On the Details tab, not Today: it is for whoever plans the trip's next run. */

/** Roughly a season: a weekly charter has run a dozen times, and the market is this year's. */
const COMPARABLE_HORIZON_MS = 90 * 24 * HOUR_MS;

/**
 * The most recent same-title trip that filled. The capacity test rides in the same grouped read, so count and row cannot disagree.
 * No crew, rank or rate, and it must not grow any (D47).
 */
export async function comparableDepartures(
  db: AppDb,
  shopId: string,
  departures: readonly { id: string; title: string; startsAt: Date; priceCents: number | null }[],
): Promise<Map<string, { title: string; startsAt: Date; samePrice: boolean } | null>> {
  const answer = new Map<string, { title: string; startsAt: Date; samePrice: boolean } | null>(
    departures.map((trip) => [trip.id, null]),
  );
  if (departures.length === 0) return answer;
  const startTimes = departures.map((trip) => trip.startsAt.getTime());
  const horizon = new Date(Math.min(...startTimes) - COMPARABLE_HORIZON_MS);
  const latest = new Date(Math.max(...startTimes));

  const candidates = await db
    .select({
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      priceCents: tripsWithDeleted.priceCents,
    })
    .from(tripsWithDeleted)
    .leftJoin(
      bookings,
      and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.shopId, shopId), seatNotCancelled),
    )
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          inArray(tripsWithDeleted.title, [...new Set(departures.map((trip) => trip.title))]),
          lt(tripsWithDeleted.endsAt, latest),
          gte(tripsWithDeleted.endsAt, horizon),
          notInArray(
            tripsWithDeleted.id,
            departures.map((trip) => trip.id),
          ),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .having(sql`count(${bookings.id}) >= ${tripsWithDeleted.capacity}`)
    .orderBy(desc(tripsWithDeleted.endsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));

  for (const trip of departures) {
    const match = candidates.find(
      (candidate) =>
        candidate.title === trip.title && candidate.endsAt.getTime() < trip.startsAt.getTime(),
    );
    answer.set(
      trip.id,
      match
        ? {
            title: match.title,
            startsAt: match.startsAt,
            // Both null ("ask the shop") reads as the same price.
            samePrice: match.priceCents === trip.priceCents,
          }
        : null,
    );
  }
  return answer;
}

/** Null when there is nothing true to say; a trip id from another shop answers null. */
export async function getTripOpenSeatsDebrief(
  db: AppDb,
  shopId: string,
  tripId: string,
  timeZone: string,
  now: Date = nowDate(),
): Promise<OpenSeatsDebrief | null> {
  const [trip] = await db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      capacity: trips.capacity,
      priceCents: trips.priceCents,
    })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), eq(trips.id, tripId), eq(trips.status, "scheduled")))
    .limit(1);
  if (!trip) return null;
  const [[seats], neverSentDeal, comparables] = await Promise.all([
    db
      .select({ booked: sql<number>`count(*)::int`, lastBookingAt: max(bookings.createdAt) })
      .from(bookings)
      .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, trip.id), seatNotCancelled)),
    // Answered by the module that owns last-minute deals.
    tripIdsNeverSentLastMinuteDeal(db, shopId, [trip.id]),
    comparableDepartures(db, shopId, [trip]),
  ]);
  return openSeatsDebrief(
    {
      capacity: trip.capacity,
      booked: seats?.booked ?? 0,
      startsAt: trip.startsAt,
      timeZone,
      lastBookingAt: seats?.lastBookingAt ?? null,
      dealSent: !neverSentDeal.has(trip.id),
      comparable: comparables.get(trip.id) ?? null,
    },
    now,
  );
}

/** One grouped read over live, scheduled departures in `[startUtc, endUtc)`, booked counted as in {@link getTripOpenSeatsDebrief}; `departuresWithEmptySeats` decides. */
export async function getMonthDeparturesWithEmptySeats(
  db: AppDb,
  shopId: string,
  window: { startUtc: Date; endUtc: Date },
  now: Date = nowDate(),
) {
  const rows = await db
    .select({
      tripId: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      capacity: tripsWithDeleted.capacity,
      booked: sql<number>`count(${bookings.id})::int`,
    })
    .from(tripsWithDeleted)
    .leftJoin(
      bookings,
      and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.shopId, shopId), seatNotCancelled),
    )
    .where(
      and(
        and(
          notRehearsal(tripsWithDeleted),
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.startsAt, window.startUtc),
          lt(tripsWithDeleted.startsAt, window.endUtc),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(
      tripsWithDeleted.id,
      tripsWithDeleted.title,
      tripsWithDeleted.startsAt,
      tripsWithDeleted.capacity,
    );
  return departuresWithEmptySeats(rows, now);
}
