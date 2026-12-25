import { and, asc, eq, exists, lte, ne } from "drizzle-orm";
import { listStandingDepartureMarksByTrip } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { inLongList } from "@/db/platform/query-helpers";
import { bookings, includingRehearsals, trips } from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { listRollCallGaps } from "./roll-call-gaps";

/**
 * A shop's safety record: four counts and the days they cover (glossary "Safety record"), shown only
 * when the owner turns it on. Departures run: home, not cancelled or a rehearsal, with a booked seat and
 * not everyone counted ashore. Boardings: diver seats counted aboard at the dock. Closed: no gap in
 * `listRollCallGaps`'s `historical` mode. Cleared: every diver `ready` when counted
 * (ADR 20261015-roll-call-records-readiness). No minimum; no run departure is `null`, never four zeros.
 */
export type SafetyRecord = {
  startsOn: CalendarDate;
  endsOn: CalendarDate;
  departures: number;
  boardings: number;
  rollCallsCompleted: number;
  readinessCompleted: number;
};

/** The readers take an id list, kept short. */
const CHUNK = 100;

export async function readSafetyRecord(
  db: AppDb,
  shopId: string,
  timeZone: string,
  now: Date = nowDate(),
): Promise<SafetyRecord | null> {
  const candidates = await db
    .select({ id: trips.id, startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        notRehearsal(trips),
        eq(trips.status, "scheduled"),
        lte(trips.startsAt, now),
        exists(
          db
            .select({ id: bookings.id })
            .from(includingRehearsals(bookings, "asked only of a departure already kept"))
            .where(
              and(
                eq(bookings.shopId, shopId),
                eq(bookings.tripId, trips.id),
                eq(bookings.status, "booked"),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const home = candidates.filter((trip) => hasReturned(trip.endsAt, now));
  if (home.length === 0) return null;

  const riders = await db
    .select({ id: bookings.id })
    .from(includingRehearsals(bookings, "asked only of the departures already kept"))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inLongList(
          bookings.tripId,
          home.map((trip) => trip.id),
        ),
        // Snorkelers and riders are counted aboard too, but are not divers boarded.
        ne(bookings.participantType, "diver"),
      ),
    );
  const notDivers = new Set(riders.map((row) => row.id));
  let boardings = 0;
  let rollCallsCompleted = 0;
  let readinessCompleted = 0;
  const ran: typeof home = [];
  for (const chunk of chunks(home)) {
    const ids = chunk.map((trip) => trip.id);
    const [marks, gaps] = await Promise.all([
      listStandingDepartureMarksByTrip(db, shopId, ids),
      listRollCallGaps(db, shopId, now, ids, { historical: true }),
    ]);
    const open = new Set(gaps.map((gap) => gap.tripId));
    for (const trip of chunk) {
      const standing = [...(marks.get(trip.id) ?? [])]
        .filter(([bookingId]) => !notDivers.has(bookingId))
        .map(([, mark]) => mark);
      const aboard = standing.filter((mark) => mark.status === "boarded");
      if (standing.length > 0 && aboard.length === 0) continue;
      ran.push(trip);
      boardings += aboard.length;
      if (aboard.length > 0 && !open.has(trip.id)) rollCallsCompleted += 1;
      if (aboard.length > 0 && aboard.every((mark) => mark.readinessStatus === "ready")) {
        readinessCompleted += 1;
      }
    }
  }
  if (ran.length === 0) return null;

  const first = ran[0];
  const last = ran[ran.length - 1];
  if (!first || !last) return null;
  return {
    startsOn: calendarDateInTimezone(first.startsAt, timeZone),
    endsOn: calendarDateInTimezone(last.startsAt, timeZone),
    departures: ran.length,
    boardings,
    rollCallsCompleted,
    readinessCompleted,
  };
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}
