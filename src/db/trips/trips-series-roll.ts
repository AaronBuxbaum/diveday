import { and, asc, eq, gt, gte, isNull, ne, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { shops, tripSeries } from "@/db/schema";
import {
  type CalendarDate,
  calendarDateInTimezone,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { SERIES_HORIZON_DAYS } from "@/lib/trips/recurrence";
import { materializeWindow } from "./trips-series-materialize";

export type SeriesRollResult = {
  created: number;
  /** Dates left off because the hull is in the yard; not closed, so a later roll can add them. */
  inTheYard: CalendarDate[];
};

/**
 * Roll one series' horizon forward to `SERIES_HORIZON_DAYS` from today; idempotent. Starts at today, so past
 * deleted dates never return. Null when unknown, with no template, or with an archived course.
 */
export async function rollSeriesForward(
  db: AppDb,
  shopId: string,
  seriesId: string,
  now: Date = nowDate(),
): Promise<SeriesRollResult | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ series: tripSeries, timeZone: shops.timezone })
      .from(tripSeries)
      .innerJoin(shops, eq(shops.id, tripSeries.shopId))
      .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
      .limit(1)
      // Load-bearing lock: `materializeWindow` reads then inserts, so two overlapping passes under READ COMMITTED
      // (nightly cron and a staff save) would both fill the same slots with duplicate bookable departures.
      // The series row is locked because the missing trips have no row; `createTripSeries` already holds it.
      .for("update");
    if (!row) return null;
    const today = calendarDateInTimezone(now, row.timeZone);
    const created = await materializeWindow(tx, {
      series: row.series,
      timeZone: row.timeZone,
      from: today,
      through: shiftCalendarDate(today, SERIES_HORIZON_DAYS),
    });
    if (!created) return null;
    return { created: created.created.length, inTheYard: created.inTheYard };
  });
}

export type SeriesSweepResult = {
  seriesConsidered: number;
  seriesExtended: number;
  tripsCreated: number;
  failures: number;
  /** Runs that were due but did not fit in this pass — zero on a healthy night. */
  deferred: number;
  /** Cadence dates in reach left off because the hull is in the yard. */
  yardDatesLeftOff: number;
};

/** How many runs one nightly pass rolls: generous, so no shop's schedule pushes another's off the 60-second end. */
const SERIES_SWEEP_LIMIT = 500;

/** The nightly pass behind `/api/cron/trip-series`; `docs/engineering/code-notes/db-trips-trips-series.md`. */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function rollAllSeriesForward(
  db: AppDb,
  now: Date = nowDate(),
): Promise<SeriesSweepResult> {
  const cutoff = calendarDateInTimezone(shiftDaysUtc(now, -1), "UTC");
  // A cadence that cannot generate (a pre-migration row) is left out, or it would fail every night.
  const runnable = and(
    gt(tripSeries.weekdayMask, 0),
    ne(tripSeries.anchorDate, ""),
    or(isNull(tripSeries.endsOn), gte(tripSeries.endsOn, cutoff)),
  );
  const candidates = await db
    .select({ id: tripSeries.id, shopId: tripSeries.shopId })
    .from(tripSeries)
    .where(runnable)
    // `nulls first` in raw SQL: Drizzle's `asc()` appends its own keyword. Never-rolled runs go first.
    .orderBy(...unshownOrder(sql`${tripSeries.lastRolledAt} asc nulls first`, asc(tripSeries.id)))
    .limit(SERIES_SWEEP_LIMIT + 1);

  const batch = candidates.slice(0, SERIES_SWEEP_LIMIT);
  const summary: SeriesSweepResult = {
    seriesConsidered: batch.length,
    seriesExtended: 0,
    tripsCreated: 0,
    failures: 0,
    // One extra row says whether anything waited; the next pass takes it first.
    deferred: candidates.length > SERIES_SWEEP_LIMIT ? candidates.length - SERIES_SWEEP_LIMIT : 0,
    yardDatesLeftOff: 0,
  };
  for (const candidate of batch) {
    const result = await rollSeriesForward(db, candidate.shopId, candidate.id, now);
    // Stamped whatever happened, so a series that fails every night still goes
    // to the back of the queue instead of holding the front of it.
    await db
      .update(tripSeries)
      .set({ lastRolledAt: now })
      .where(and(eq(tripSeries.id, candidate.id), eq(tripSeries.shopId, candidate.shopId)));
    if (!result) {
      summary.failures += 1;
      continue;
    }
    summary.yardDatesLeftOff += result.inTheYard.length;
    if (result.created > 0) {
      summary.seriesExtended += 1;
      summary.tripsCreated += result.created;
    }
  }
  return summary;
}

/** Whole days added to an instant, for a UTC-only pre-filter bound. */
function shiftDaysUtc(instant: Date, days: number): Date {
  return new Date(instant.getTime() + days * 86_400_000);
}
