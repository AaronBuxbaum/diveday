import { type AnyColumn, and, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@/db/client";
import { allOf, anyOf } from "@/db/platform/conditions";
import { asInteger, asJson, jsonInstant } from "@/db/platform/sql-values";
import { type TripRows, tripScheduleDays } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import type { MeetingWindow } from "@/lib/trips/trip-phase";
import { tripOwnedBy } from "./trip-of-shop";

/**
 * **The real meeting windows of the multi-day runs among these departures**
 * (`trip_schedule_days`), which the stage rule reads so a tap said inside a
 * window that crosses midnight is not dropped at midnight (`readTap`).
 *
 * No departure is skipped for being short: a course on two consecutive days
 * (Saturday 14:00-18:00, Sunday 08:00-10:00) is under 24 hours end to end and
 * still meets on two days. One query covers every departure asked about. A run
 * with no windows on file is absent from the map, and the rule keeps its
 * shop-day reading.
 */
export async function meetingWindowsByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, MeetingWindow[]>> {
  const byTrip = new Map<string, MeetingWindow[]>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      tripId: tripScheduleDays.tripId,
      startsAt: tripScheduleDays.startsAt,
      endsAt: tripScheduleDays.endsAt,
    })
    .from(tripScheduleDays)
    .where(
      and(inArray(tripScheduleDays.tripId, tripIds), tripOwnedBy(tripScheduleDays.tripId, shopId)),
    );
  for (const row of rows) {
    const windows = byTrip.get(row.tripId) ?? [];
    windows.push({ startsAt: row.startsAt, endsAt: row.endsAt });
    byTrip.set(row.tripId, windows);
  }
  return byTrip;
}

/**
 * **The departures that meet on one shop day**, as a condition on `trips`:
 * one that leaves inside the day, or a multi-day run with a meeting window
 * starting inside it, so day two of a course that began yesterday is today's
 * too. The rule `listShopDayDepartures` and `meetsOnShopDay` keep.
 */
export function meetsOnShopDaySql(trip: TripRows, day: { from: Date; to: Date }): SQL {
  return anyOf(
    allOf(gte(trip.startsAt, day.from), lt(trip.startsAt, day.to)),
    inArray(
      trip.id,
      sql`(select ${tripScheduleDays.tripId} from ${tripScheduleDays} where ${tripScheduleDays.startsAt} >= ${day.from.toISOString()}::timestamptz and ${tripScheduleDays.startsAt} < ${day.to.toISOString()}::timestamptz)`,
    ),
  );
}

export const asDayWindows = asJson(
  z.array(z.object({ startsAt: jsonInstant, endsAt: jsonInstant })),
);

type DayMarks = { tripId: AnyColumn; meetingDay: AnyColumn };

/**
 * **Only the roll call of the meeting day being counted now**, as a
 * condition on `roll_call_events`: for a departure with several meeting days,
 * results taken from that day's boundary on; for a departure with one day (or
 * none on file), everything, exactly as before. The boundary is
 * `rollCallDayStarts`'s (src/lib/trips/trip-days.ts) in SQL: halfway between the
 * day before's end and the day's start, never after that start, and the
 * latest such boundary already passed. One correlated subquery, so a reader
 * that asks it sends no extra statement.
 *
 * The readers of "who is aboard now" take it (the manifest's own count, the
 * desk's boarded list, Today's boats out), so a course's second Saturday
 * starts its count empty instead of showing the first Saturday's as done. The
 * question "is anybody still missing" does not: a person recorded not back
 * aboard on day one stays missing until they are counted again
 * (`listRollCallGaps`, `listUnaccountedForByTrip`).
 */
export function currentMeetingDayMarks(marks: DayMarks, now: Date = nowDate()): SQL {
  return sql`${rollCallDayIndex(marks)} = ${rollCallCurrentDayIndex(marks, now)}`;
}

/**
 * Each later meeting day's roll-call boundary for the row's departure, as a
 * derived table (`boundary`, null for day one). `rollCallDayStarts`'s rule in
 * SQL; correlated on the marks' `trip_id`, qualified because inside a
 * subquery a bare column name would bind to "d".
 */
function dayBoundaries(marks: DayMarks): SQL {
  return sql`(
    select case when lag(d.ends_at) over w is null then null else least(
      d.starts_at,
      d.starts_at - (d.starts_at - lag(d.ends_at) over w) / 2
    ) end as boundary
    from ${tripScheduleDays} d
    where d.trip_id = ${marks.tripId}
    window w as (order by d.starts_at)
  )`;
}

/**
 * **The meeting day a roll-call result belongs to** (0-based, `rollCallDayOf`
 * in SQL): the day selected at capture, else 0 on a one-day departure and -1 on a longer
 * one. `thisTrip` is nested to keep its column's table name: bare, `trip_id` binds to "d".
 */
export function rollCallDayIndex(marks: DayMarks): SQL<number> {
  const thisTrip = sql`d.trip_id = ${marks.tripId}`;
  return sql`coalesce(${marks.meetingDay}, case when
    (select count(*) from ${tripScheduleDays} d where ${thisTrip}) > 1
    then -1 else 0 end)`.mapWith(asInteger);
}

/** The meeting day being counted at `now` for the row's departure (0-based). */
export function rollCallCurrentDayIndex(marks: DayMarks, now: Date = nowDate()): SQL<number> {
  return sql`(
    select count(*)::int from ${dayBoundaries(marks)} b
    where b.boundary <= ${now.toISOString()}::timestamptz
  )`.mapWith(asInteger);
}
