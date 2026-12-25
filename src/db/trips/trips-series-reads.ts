import { and, asc, count, desc, eq, gt, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { departuresMayBeAtSea } from "@/db/boarding/aboard-at-sea";
import type { AppDb } from "@/db/client";
import { asInstant } from "@/db/platform/sql-values";
import { bookings, courses, tripSeries, trips, tripsWithDeleted } from "@/db/schema";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { seriesFiresOn, type WeekdaySet } from "@/lib/trips/recurrence";
import { seatNotCancelled } from "./trips-queries";

/** A repeating trip the public schedule can say keeps running past its horizon. */
export type RunningPublicSeries = {
  /** The furthest-out public date's title: what the board calls it now. */
  title: string;
  intervalWeeks: number;
  weekdayMask: WeekdaySet;
};

/**
 * Open-ended runs with a generating cadence and a public scheduled live date ahead, so the schedule's last
 * month can say they keep running. At most `limit`, soonest first.
 */
export async function listRunningPublicSeries(
  db: AppDb,
  shopId: string,
  now: Date = nowDate(),
  limit = 3,
): Promise<RunningPublicSeries[]> {
  // One row per run: `DISTINCT ON` keeps each run's furthest date; the window keeps its soonest.
  const rows = await db
    .selectDistinctOn([trips.seriesId], {
      seriesId: tripSeries.id,
      intervalWeeks: tripSeries.intervalWeeks,
      weekdayMask: tripSeries.weekdayMask,
      title: trips.title,
      soonest: sql`min(${trips.startsAt}) over (partition by ${trips.seriesId})`.mapWith(asInstant),
    })
    .from(tripSeries)
    .innerJoin(trips, and(eq(trips.seriesId, tripSeries.id), eq(trips.shopId, tripSeries.shopId)))
    .where(
      and(
        eq(tripSeries.shopId, shopId),
        isNull(tripSeries.endsOn),
        // The sweep's own `runnable` test (`rollAllSeriesForward`): a run it
        // never considers is not one the board may promise more of.
        gt(tripSeries.weekdayMask, 0),
        ne(tripSeries.anchorDate, ""),
        eq(trips.status, "scheduled"),
        eq(trips.isPrivate, false),
        gt(trips.startsAt, now),
      ),
    )
    .orderBy(trips.seriesId, desc(trips.startsAt), asc(trips.title), asc(trips.id));
  const bySeries = new Map<string, RunningPublicSeries>();
  // Soonest-running first, as the board's end lists them.
  for (const row of rows.sort((a, b) => a.soonest.getTime() - b.soonest.getTime())) {
    bySeries.set(row.seriesId, {
      title: row.title,
      intervalWeeks: row.intervalWeeks,
      weekdayMask: row.weekdayMask,
    });
  }
  if (bySeries.size === 0) return [];
  // One read for every run's template, not one per run: this sits in the
  // public schedule's body.
  const rollable = await seriesTemplatesThatCanRoll(db, shopId, [...bySeries.keys()]);
  return [...bySeries]
    .filter(([seriesId]) => rollable.has(seriesId))
    .slice(0, limit)
    .map(([, entry]) => entry);
}

/** Runs whose furthest-out date's course is still active, so the roll can copy them. */
async function seriesTemplatesThatCanRoll(
  db: AppDb,
  shopId: string,
  seriesIds: string[],
): Promise<Set<string>> {
  const templates = await db
    .selectDistinctOn([trips.seriesId], {
      seriesId: trips.seriesId,
      courseId: trips.courseId,
      courseActive: courses.isActive,
    })
    .from(trips)
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, trips.shopId)))
    .where(and(inArray(trips.seriesId, seriesIds), eq(trips.shopId, shopId)))
    .orderBy(trips.seriesId, desc(trips.startsAt), asc(trips.title), asc(trips.id));
  return new Set(
    templates
      .filter((template) => template.courseId === null || template.courseActive === true)
      .flatMap((template) => (template.seriesId ? [template.seriesId] : [])),
  );
}

/** The series row itself, scoped to a shop — cadence for a horizon-roll. */
export async function getTripSeriesById(db: AppDb, shopId: string, seriesId: string) {
  const [row] = await db
    .select()
    .from(tripSeries)
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/** An upcoming date no longer on the cadence; `booked` is why cancelling is offered, not done. */
export type OffCadenceSeriesTrip = {
  id: string;
  title: string;
  startsAt: Date;
  occurrenceDate: CalendarDate;
  booked: number;
};

/**
 * Still-scheduled future instances whose slot the cadence no longer fires on, after staff narrow a run.
 * Judged on `series_occurrence_date`, not `starts_at`; slotless instances and ones possibly at sea
 * (`departureMayBeAtSea`, H-20261015-aboard-diver-removal-at) are left out.
 */
export async function listOffCadenceSeriesTrips(
  db: AppDb,
  shopId: string,
  seriesId: string,
  now: Date = nowDate(),
): Promise<OffCadenceSeriesTrip[]> {
  const [series] = await db
    .select()
    .from(tripSeries)
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  if (!series) return [];
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      occurrenceDate: tripsWithDeleted.seriesOccurrenceDate,
      booked: count(bookings.id),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), seatNotCancelled))
    .where(
      and(
        and(
          eq(tripsWithDeleted.seriesId, seriesId),
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.startsAt, now),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  const cadence = {
    anchorDate: series.anchorDate,
    pattern: { intervalWeeks: series.intervalWeeks, weekdays: series.weekdayMask },
    endsOn: series.endsOn,
  };
  const offCadence = rows.filter(
    (row): row is typeof row & { occurrenceDate: string } =>
      row.occurrenceDate !== null && !seriesFiresOn(cadence, row.occurrenceDate),
  );
  const atSea = await departuresMayBeAtSea(db, {
    shopId,
    departures: offCadence.map((row) => ({ tripId: row.id, startsAt: row.startsAt })),
    now,
  });
  return offCadence.filter((row) => !atSea.has(row.id)).map((row) => ({ ...row }));
}
