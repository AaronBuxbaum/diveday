import { and, asc, eq, gte, isNotNull, lt, or, sql } from "drizzle-orm";
import {
  listDepartureCrewRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { tripScheduleDays, trips } from "@/db/schema";
import {
  blockedOnNextBoatDay,
  type HorizonReadinessEvidence,
  type NextBoatDayBlocked,
  sharedInHorizonReadiness,
} from "@/features/boarding/blockers";
import type { ShopClock } from "@/features/day/shop-clock";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import { isBlockedAboard } from "./today";
import {
  blockedAboardOnBoatsOut,
  type DepartureSummary,
  departureCardFacts,
  summarizeDepartures,
} from "./today-departure-summaries";
import { shopDay } from "./today-shared";

/** The trip id staff would check in for now, or null with no departure today; prefers a boat not yet finished. For the palette's boarding jump. */
export async function todayNextDepartureTripId(
  db: AppDb,
  shopId: string,
  clock: ShopClock,
): Promise<string | null> {
  return nextOfTodaysDepartures(await todaysDepartures(db, shopId, clock), clock.now);
}

/** The departure a boarding door opens: the first still out or to come, else the first. */
export function nextOfTodaysDepartures(
  todays: readonly { id: string; endsAt: Date }[],
  now: Date,
): string | null {
  const active = todays.find((row) => row.endsAt >= now) ?? todays[0];
  return active?.id ?? null;
}

/** Today's scheduled departures, clock order: the boarding door's source and ⌘K's "Today" group. */
export async function todaysDepartures(
  db: AppDb,
  shopId: string,
  clock: ShopClock,
): Promise<{ id: string; title: string; startsAt: Date; endsAt: Date }[]> {
  // By meeting day, not the whole window: a two-Saturday course is today's on both and on none between. No day rows reads `trips.starts_at`.
  const rows = await db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: sql<Date>`coalesce(${tripScheduleDays.startsAt}, ${trips.startsAt})`.mapWith(
        tripScheduleDays.startsAt,
      ),
      endsAt: sql<Date>`coalesce(${tripScheduleDays.endsAt}, ${trips.endsAt})`.mapWith(
        tripScheduleDays.endsAt,
      ),
    })
    .from(trips)
    .leftJoin(
      tripScheduleDays,
      and(
        eq(tripScheduleDays.tripId, trips.id),
        gte(tripScheduleDays.startsAt, clock.day.from),
        lt(tripScheduleDays.startsAt, clock.day.to),
      ),
    )
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        or(
          isNotNull(tripScheduleDays.id),
          and(gte(trips.startsAt, clock.day.from), lt(trips.startsAt, clock.day.to)),
        ),
      ),
    )
    .orderBy(
      asc(sql`coalesce(${tripScheduleDays.startsAt}, ${trips.startsAt})`),
      asc(trips.title),
      asc(trips.id),
    );
  // Two of one departure's days on the same shop day read as one boat, its first.
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
}

/**
 * One shop day's departure cards, for the Tomorrow disclosure, through the readers `getTodayWork` uses so a card reads the same in both.
 * `day` is any instant inside the shop day and the "now" the cards are drawn at.
 */
export async function getShopDayDepartures(
  db: AppDb,
  shopId: string,
  timeZone: string,
  day: Date,
  evidence: HorizonReadinessEvidence,
): Promise<DepartureSummary[]> {
  const wanted = shopDay(day, timeZone);
  // By meeting day, as `getTodayWork` reads today's own cards.
  const trips = evidence.trips.filter((trip) =>
    (evidence.meetingDays.get(trip.id) ?? [trip]).some(
      (d) => shopDay(d.startsAt, timeZone) === wanted,
    ),
  );
  if (trips.length === 0) return [];
  const tripIds = trips.map((trip) => trip.id);
  const [departureRollCall, departureCrewRollCall, stagesByTrip, facts] = await Promise.all([
    listDepartureRollCallByTrip(db, shopId, tripIds),
    listDepartureCrewRollCallByTrip(db, shopId, tripIds),
    latestTripStagesByTrip(db, shopId, tripIds),
    departureCardFacts(db, shopId, trips, evidence.meetingDays),
  ]);
  return summarizeDepartures(
    trips,
    {
      readinessByTrip: evidence.readinessByTrip,
      departureRollCall,
      departureCrewRollCall,
      stagesByTrip,
      ...facts,
    },
    day,
    timeZone,
  );
}

/** The Today nav badge (`blockedOnNextBoatDay`): the same derivation the cards and summary read. */
export async function countBlockedDiversNextBoatDay(
  db: AppDb,
  shopId: string,
  clock: ShopClock,
): Promise<NextBoatDayBlocked> {
  const { timeZone, now } = clock;
  const evidence = await sharedInHorizonReadiness(db, shopId, now);
  const boatsOut = await blockedAboardOnBoatsOut(
    db,
    shopId,
    timeZone,
    now,
    new Set(evidence.trips.map((trip) => trip.id)),
  );
  const aboard = boatsOut.blocked.filter((row) => isBlockedAboard(row.readiness.blockers)).length;
  return blockedOnNextBoatDay(evidence, timeZone, now, aboard);
}
