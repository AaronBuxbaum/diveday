import { and, asc, eq, gte, isNotNull, lt, or, sql } from "drizzle-orm";
import {
  listDepartureCrewRollCallByTrip,
  listDepartureRollCallByTrip,
} from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { tripScheduleDays, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips/trips";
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

/**
 * Today's boat: the trip id staff would check in for right now, or null on a
 * day the shop has no departure. The command palette uses it to offer a
 * "Boarding — today's boat" jump straight to the manifest. Deliberately
 * lightweight — a bounded scan of scheduled trips around now, filtered to the
 * shop's calendar day, preferring a boat that hasn't finished over one that
 * already sailed.
 *
 * "Today" is the clock's own day (`clock.day`), the exact UTC pair around the
 * shop's calendar date, so the query needs no looser scan and no second pass.
 */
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

/**
 * **Today's scheduled departures, in clock order** — the boarding door's
 * source, and ⌘K's "Today" group before anything is typed (fifth loop, item
 * 13), from one read.
 */
export async function todaysDepartures(
  db: AppDb,
  shopId: string,
  clock: ShopClock,
): Promise<{ id: string; title: string; startsAt: Date; endsAt: Date }[]> {
  // **By meeting day, not by the departure's one window** (#2557): a course
  // that meets on two Saturdays is today's departure on both and on none of
  // the days between. The row carries the day's own window, so "still out or
  // to come" (`nextOfTodaysDepartures`) is that day's, not the whole run's.
  // A departure with no day rows is read from `trips.starts_at`, as before.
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
        liveTrip(),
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
 * **One shop-day's departure cards and nothing else** - the Tomorrow
 * disclosure on the shop home (app audit 2026-10-07, item 2).
 *
 * The home used to read tomorrow by calling {@link getTodayWork} a second
 * time at noon tomorrow and keeping only its `departures`: the whole action
 * queue - about forty statements of fit, nitrox, contact, waitlist, delivery,
 * staffing, payments, reviews, gear - assembled and thrown away, because the
 * spine files every job from *today's* queue (`assembleDaySpine`). This reads
 * only what a card shows, through the same readers and the same summarizer
 * `getTodayWork` builds its own stations with, so a card cannot read
 * differently in the two disclosures.
 *
 * `day` is any instant inside the shop-day wanted (the home passes noon), and
 * it is also the "now" the cards are drawn at - exactly what the second
 * `getTodayWork` call used to pass. `evidence` is the request's one readiness
 * pass; the day's boats are drawn from its horizon.
 */
export async function getShopDayDepartures(
  db: AppDb,
  shopId: string,
  timeZone: string,
  day: Date,
  evidence: HorizonReadinessEvidence,
): Promise<DepartureSummary[]> {
  const wanted = shopDay(day, timeZone);
  // By meeting day (#2557), as `getTodayWork` reads today's own cards.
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

/**
 * The Today row's nav badge: blocked divers on the next boat day, plus those
 * aboard a boat still out (`blockedOnNextBoatDay` in `./blockers` says which
 * day and why). The same derivation the shop home's cards and summary read,
 * over the same two reads, so the three cannot disagree.
 */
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
