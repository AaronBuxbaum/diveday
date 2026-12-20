import { cache } from "react";
import { listTripsReadiness } from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { meetingWindowsByTrip } from "@/db/trips/trip-meeting-windows";
import { pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { isTurnedAwaySeat } from "@/lib/boarding/manifests";
import { OPERATIONAL_MAX_TRIPS, operationalWindow } from "@/lib/day/operational-window";
import { MINUTE_MS } from "@/lib/time/clock";
import { addCalendarDays, toDateInputValue, utcToWallTime } from "@/lib/time/zoned";

/**
 * Readiness across the shared operational horizon, read once, so the nav badge and the day spine
 * cannot disagree. `OPERATIONAL_MAX_TRIPS` is a work bound, not the window; hitting it sets `truncated`.
 */

/**
 * Every in-horizon departure plus its readiness rows. Shared across the staff shell and the page by
 * {@link sharedInHorizonReadiness}; a cache keyed outside React's request scope would give a staler
 * second answer to "who is blocked".
 */
export async function inHorizonReadiness(db: AppDb, shopId: string, now: Date) {
  const { to: horizon } = operationalWindow(now);
  const { trips: fetched, nextCursor } = await pagedUpcomingTripsWithCounts(db, shopId, {
    now,
    limit: OPERATIONAL_MAX_TRIPS,
    // Day two of a course is on Today on day two.
    byMeetingDay: true,
  });
  const inWindow = fetched.filter((trip) => trip.startsAt <= horizon);
  // Truncated only if more exist past the fetch and every fetched one is still inside the horizon.
  const truncated = nextCursor !== null && inWindow.length === fetched.length;

  // The same batched call the Today queue makes, so the two surfaces never disagree.
  const readinessByTrip = new Map<string, Awaited<ReturnType<typeof listTripsReadiness>>>();
  for (const trip of inWindow) readinessByTrip.set(trip.id, []);
  const [readinessRows, meetingDays] = await Promise.all([
    listTripsReadiness(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
      now,
    ),
    meetingWindowsByTrip(
      db,
      shopId,
      inWindow.map((trip) => trip.id),
    ),
  ]);
  for (const row of readinessRows) {
    // A seat the desk turned away is back on sale: nobody's work any more.
    if (isTurnedAwaySeat(row.booking)) continue;
    readinessByTrip.get(row.booking.tripId)?.push(row);
  }
  // `upcoming` keeps the pre-horizon fetch: Today's "next departure" fallback reads past the window.
  return { trips: inWindow, upcoming: fetched, readinessByTrip, meetingDays, truncated };
}

export type HorizonReadinessEvidence = Awaited<ReturnType<typeof inHorizonReadiness>>;

/** One slot per (connection, shop, clock minute) per render; `cache()` memoizes the slot, not the pass. */
const horizonSlot = cache(
  (
    _db: AppDb,
    _shopId: string,
    _minute: number,
  ): { evidence?: Promise<HorizonReadinessEvidence> } => ({}),
);

/**
 * {@link inHorizonReadiness}, run once per render for every caller asking about the same shop in the
 * same clock minute, so the badge and the page read the same evidence. Outside a render `cache()`
 * calls straight through.
 */
export function sharedInHorizonReadiness(
  db: AppDb,
  shopId: string,
  now: Date,
): Promise<HorizonReadinessEvidence> {
  const slot = horizonSlot(db, shopId, Math.floor(now.getTime() / MINUTE_MS));
  slot.evidence ??= inHorizonReadiness(db, shopId, now);
  return slot.evidence;
}

/**
 * The blocked-diver figure for the next boat day: today while any of today's departures is still in
 * the horizon, else tomorrow, plus `aboard` (blocked divers on boats still out past the horizon).
 */
export type BoatDayEvidence = {
  trips: readonly { id: string; startsAt: Date }[];
  readinessByTrip: ReadonlyMap<string, readonly { readiness: { status: string } }[]>;
  meetingDays?: ReadonlyMap<string, readonly { startsAt: Date }[]>;
};

export type NextBoatDayBlocked = {
  day: "today" | "tomorrow";
  onDay: number;
  aboard: number;
  total: number;
};

export function blockedOnNextBoatDay(
  evidence: BoatDayEvidence,
  timeZone: string,
  now: Date,
  aboard = 0,
): NextBoatDayBlocked {
  const day = (date: Date) => toDateInputValue(utcToWallTime(date, timeZone));
  const today = day(now);
  // By meeting day: a boat is a day's when one of its days starts on it.
  const meetsOn = (trip: { id: string; startsAt: Date }, date: string) =>
    (evidence.meetingDays?.get(trip.id) ?? [trip]).some((d) => day(d.startsAt) === date);
  const sailsToday = evidence.trips.some((trip) => meetsOn(trip, today));
  const target = sailsToday
    ? today
    : toDateInputValue(addCalendarDays(utcToWallTime(now, timeZone), 1));
  let onDay = 0;
  for (const trip of evidence.trips) {
    if (!meetsOn(trip, target)) continue;
    for (const row of evidence.readinessByTrip.get(trip.id) ?? []) {
      if (row.readiness.status === "blocked") onDay += 1;
    }
  }
  return { day: sailsToday ? "today" : "tomorrow", onDay, aboard, total: onDay + aboard };
}

/** The shop home summary's two blocked figures, from {@link blockedOnNextBoatDay}'s derivation. */
export function daySummaryBlocked(
  evidence: BoatDayEvidence,
  timeZone: string,
  now: Date,
  aboard: number,
): { blocked: number; blockedTomorrow: number } {
  const next = blockedOnNextBoatDay(evidence, timeZone, now, aboard);
  return next.day === "today"
    ? { blocked: next.total, blockedTomorrow: 0 }
    : { blocked: next.aboard, blockedTomorrow: next.onDay };
}
