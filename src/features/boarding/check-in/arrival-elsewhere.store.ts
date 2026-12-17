import { and, asc, eq, gte, inArray } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { personSearchMatch } from "@/db/people/person-search";
import { queryAll } from "@/db/platform/query-helpers";
import { bookings, people, trips } from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";

import { HOUR_MS } from "@/lib/time/clock";
import { hasArrivals, listCheckInQueue } from "./store";
import type { CheckInQueueRow } from "./types";

const ELSEWHERE_LIMIT = 3;
const MIN_QUERY = 2;

export type ArrivalElsewhere = {
  personId: string;
  fullName: string;
  next: { tripId: string; tripTitle: string; startsAt: Date } | null;
};

/**
 * When nobody arriving matches, the shop-wide answer: the people the palette's diver search matches and
 * each one's next seat. Reads only, scoped to the shop.
 */
export async function arrivalElsewhere(
  db: DbExecutor,
  shopId: string,
  rawQuery: string,
  now: Date,
): Promise<ArrivalElsewhere[]> {
  const query = rawQuery.trim();
  if (query.length < MIN_QUERY) return [];
  const matched = await db
    .select({ id: people.id, fullName: people.fullName })
    .from(people)
    .where(and(eq(people.shopId, shopId), personSearchMatch(people, { shopId, query })))
    .orderBy(people.fullName, people.id)
    .limit(ELSEWHERE_LIMIT);
  if (matched.length === 0) return [];
  const seats = await db
    .select({
      personId: bookings.personId,
      tripId: trips.id,
      tripTitle: trips.title,
      startsAt: trips.startsAt,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(
          bookings.personId,
          matched.map((person) => person.id),
        ),
        seatNotCancelled,
        eq(trips.status, "scheduled"),
        // A boat boarding now is still the seat a caller means.
        gte(trips.startsAt, new Date(now.getTime() - HOUR_MS)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const nextByPerson = new Map<string, ArrivalElsewhere["next"]>();
  for (const seat of seats) {
    if (nextByPerson.has(seat.personId)) continue;
    nextByPerson.set(seat.personId, {
      tripId: seat.tripId,
      tripTitle: seat.tripTitle,
      startsAt: seat.startsAt,
    });
  }
  return matched.map((person) => ({
    personId: person.id,
    fullName: person.fullName,
    next: nextByPerson.get(person.id) ?? null,
  }));
}

/** Today's arrival lookup in one read. With a query the counter is open by definition. */
export async function readArrivalLookup(
  db: AppDb,
  shopId: string,
  query: string,
  now: Date,
): Promise<{ rows: CheckInQueueRow[]; counterOpen: boolean; elsewhere: ArrivalElsewhere[] }> {
  if (!query) return { rows: [], counterOpen: await hasArrivals(db, shopId, now), elsewhere: [] };
  const [rows, elsewhere] = await queryAll(db, [
    () => listCheckInQueue(db, shopId, { query, now }),
    () => arrivalElsewhere(db, shopId, query, now),
  ]);
  return { rows, counterOpen: true, elsewhere };
}
