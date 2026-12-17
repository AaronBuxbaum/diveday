/**
 * Multi-day departures: the meeting days one trip holds, so a course weekend is
 * one roster, one set of waivers, one certify. Days share day one's wall-clock
 * window (DST-safe via `addCalendarDays`) on consecutive days, unless the shop
 * names dates (in order, within {@link MAX_TRIP_SPAN_DAYS}; never reordered) or
 * per-day hours (`laterHours`).
 *
 * Gaps read as days ashore (ADR 20261104-roll-call-by-meeting-day): today's
 * departure, "the boat is out" and every roll-call result are per meeting day.
 * The check-in queue, running late, `/ready`'s recap, help requests and
 * fly-safe still read the run's one window.
 */

import {
  type CalendarDate,
  calendarDaysBetween,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";
import {
  addCalendarDays,
  parseWallTime,
  toTimeInputValue,
  utcToWallTime,
  type WallTime,
} from "@/lib/time/zoned";
import { hasReturned } from "./trips";

/** A departure meets on at least one day, by definition. */
export const MIN_TRIP_DAYS = 1;

/** A fortnight: every itinerary a shop runs as one departure; a typo cannot mint a year of days. */
export const MAX_TRIP_DAYS = 14;

/** Six weeks from day one to the last: room for a weekends course, not a season. */
export const MAX_TRIP_SPAN_DAYS = 42;

/** The most calendar days one meeting day may come after the one before it: the whole span. */
export const MAX_MEETING_DAY_GAP_DAYS: number = MAX_TRIP_SPAN_DAYS;

/** One meeting day as wall time in the shop's own zone. */
export type MeetingDayWall = { start: WallTime; end: WallTime };

/** Whether `value` is a day count a trip may actually carry. */
export function isTripDayCount(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_TRIP_DAYS && value <= MAX_TRIP_DAYS;
}

export type MeetingDaysResult =
  | { ok: true; days: MeetingDayWall[] }
  | { ok: false; reason: "invalid" | "days_out_of_order" | "end_before_start" };

/** One later day's own hours as the form sends them (`HH:MM`); empty is day one's. */
export type MeetingDayHours = { start: string; end: string };

const dateOf = (wall: WallTime): CalendarDate =>
  `${String(wall.year).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;

const minuteOfDay = (wall: WallTime) => wall.hour * 60 + wall.minute;
/** A wall time as one sortable number, for "does this day start after that one ends". */
const wallOrder = (wall: WallTime) =>
  ((wall.year * 13 + wall.month) * 32 + wall.day) * 1440 + minuteOfDay(wall);

/** An end before the start is next morning only up to this many hours (a 20:00–01:00 night dive). */
const MAX_OVERNIGHT_WINDOW_HOURS = 12;

/**
 * Where a wall-clock window typed as two times on one date really ends: on
 * that date when the end is after the start, on the next morning when it is
 * before and the night is no longer than {@link MAX_OVERNIGHT_WINDOW_HOURS},
 * and `null` (end before start) otherwise.
 */
export function wallWindowEnd(start: WallTime, end: WallTime): WallTime | null {
  const length = minuteOfDay(end) - minuteOfDay(start);
  if (length > 0) return end;
  if (length < 0 && length + 24 * 60 <= MAX_OVERNIGHT_WINDOW_HOURS * 60) {
    return addCalendarDays(end, 1);
  }
  return null;
}

/**
 * The meeting days a submission asks for: consecutive, or day one plus one
 * named date per later day, each with day one's window unless `laterHours`
 * names its own. `invalid`: out of range, nonexistent, or a forged/stale list.
 * `days_out_of_order` and `end_before_start` get their own sentences.
 */
export function meetingDaysFor(
  day: MeetingDayWall,
  dayCount: number,
  laterDates: readonly string[] = [],
  laterHours: readonly MeetingDayHours[] = [],
): MeetingDaysResult {
  if (!isTripDayCount(dayCount)) return { ok: false, reason: "invalid" };
  if (laterHours.length > 0 && laterHours.length !== dayCount - 1) {
    return { ok: false, reason: "invalid" };
  }
  if (laterDates.length > 0 && laterDates.length !== dayCount - 1) {
    return { ok: false, reason: "invalid" };
  }
  if (!laterDates.every((date) => isValidCalendarDate(date))) {
    return { ok: false, reason: "invalid" };
  }
  const first = dateOf(day.start);
  // No named dates is the consecutive run.
  const dates =
    laterDates.length > 0
      ? laterDates
      : Array.from({ length: dayCount - 1 }, (_, index) =>
          dateOf(addCalendarDays(day.start, index + 1)),
        );
  let previous = first;
  const days: MeetingDayWall[] = [day];
  for (const [index, date] of dates.entries()) {
    const step = calendarDaysBetween(previous, date);
    if (step < 1 || step > MAX_MEETING_DAY_GAP_DAYS) {
      return { ok: false, reason: "days_out_of_order" };
    }
    const offset = calendarDaysBetween(first, date);
    if (offset > MAX_TRIP_SPAN_DAYS) return { ok: false, reason: "days_out_of_order" };
    const hours = laterHours[index];
    if (hours && (hours.start !== "" || hours.end !== "")) {
      const start = parseWallTime(date, hours.start || toTimeInputValue(day.start));
      const typedEnd = parseWallTime(date, hours.end || toTimeInputValue(day.end));
      if (!start || !typedEnd) return { ok: false, reason: "invalid" };
      // A night out ends the next morning, as day one's does.
      const end = wallWindowEnd(start, typedEnd);
      if (!end) return { ok: false, reason: "end_before_start" };
      // A day starts once the day before has ended: overlapping windows would
      // blur whose roll call a tap belongs to.
      const before = days.at(-1);
      if (before && wallOrder(start) < wallOrder(before.end)) {
        return { ok: false, reason: "days_out_of_order" };
      }
      days.push({ start, end });
    } else {
      days.push({
        start: addCalendarDays(day.start, offset),
        end: addCalendarDays(day.end, offset),
      });
    }
    previous = date;
  }
  return { ok: true, days };
}

/** The later days' hours a form sent, or `null` for a forged shape. */
export function laterHoursFromForm(
  starts: readonly unknown[],
  ends: readonly unknown[],
): MeetingDayHours[] | null {
  if (starts.length !== ends.length) return null;
  const hours: MeetingDayHours[] = [];
  for (const [index, start] of starts.entries()) {
    const end = ends[index];
    if (typeof start !== "string" || typeof end !== "string") return null;
    hours.push({ start, end });
  }
  return hours;
}

/** The later days' own hours of a stored departure, in the shop's zone, for the edit form. */
export function laterMeetingHours(days: readonly DayWindow[], timeZone: string): MeetingDayHours[] {
  return days.slice(1).map((day) => ({
    start: toTimeInputValue(utcToWallTime(day.startsAt, timeZone)),
    end: toTimeInputValue(utcToWallTime(day.endsAt, timeZone)),
  }));
}

/** The later days' dates for the edit form; empty when consecutive. */
export function laterMeetingDates(dayStarts: readonly CalendarDate[]): CalendarDate[] {
  const [first, ...rest] = dayStarts;
  if (!first || rest.length === 0) return [];
  const consecutive = rest.every((date, index) => calendarDaysBetween(first, date) === index + 1);
  return consecutive ? [] : rest;
}

/**
 * Whether a departure meets on a shop day: one of its meeting days starts
 * inside `day`. A course on two Saturdays is today's on both, none between.
 */
export function meetsOnShopDay(
  trip: { startsAt: Date },
  meetingDays: readonly { startsAt: Date }[],
  day: { from: Date; to: Date },
): boolean {
  const within = (instant: Date) => instant >= day.from && instant < day.to;
  return meetingDays.length > 0
    ? meetingDays.some((d) => within(d.startsAt))
    : within(trip.startsAt);
}

/** One meeting day's real window (`trip_schedule_days`), as instants. */
export type DayWindow = { startsAt: Date; endsAt: Date };

/** A departure's meeting days in order, or its one window when it has no day rows. */
export function meetingDayWindows(
  trip: DayWindow,
  meetingDays: readonly DayWindow[] | undefined,
): DayWindow[] {
  if (!meetingDays || meetingDays.length === 0) {
    return [{ startsAt: trip.startsAt, endsAt: trip.endsAt }];
  }
  return [...meetingDays].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/**
 * Which meeting day a roll-call result belongs to: checkpoints are keyed per
 * booking, not per day, so each result belongs to the day it was taken. A
 * boundary sits halfway between days, never after a day's start, so a late
 * Saturday dock count stays Saturday's. Day one's start is `-Infinity`.
 */
export function rollCallDayStarts(windows: readonly DayWindow[]): number[] {
  return windows.map((day, index) => {
    const before = windows[index - 1];
    if (!before) return Number.NEGATIVE_INFINITY;
    const start = day.startsAt.getTime();
    const halfway = (before.endsAt.getTime() + start) / 2;
    return Math.min(start, halfway);
  });
}

/** Later days' roll-call boundaries as ISO instants, for the offline copy; undefined for one day. */
export function rollCallDayBoundariesOf(
  windows: readonly DayWindow[] | undefined,
): string[] | undefined {
  if (!windows || windows.length < 2) return undefined;
  const ordered = [...windows].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  return rollCallDayStarts(ordered)
    .slice(1)
    .map((start) => new Date(start).toISOString());
}

/** The index of the meeting day an instant's roll-call result belongs to. */
export function rollCallDayOf(dayStarts: readonly number[], instant: Date): number {
  const at = instant.getTime();
  let day = 0;
  for (let index = 1; index < dayStarts.length; index++) {
    if (at >= (dayStarts[index] ?? Number.POSITIVE_INFINITY)) day = index;
  }
  return day;
}

/** Whether the boat is out on a meeting day; between meeting days nobody is on the water. */
export function onTheWaterDay(windows: readonly DayWindow[], now: Date): DayWindow | null {
  return (
    windows.find(
      (day) => day.startsAt.getTime() <= now.getTime() && !hasReturned(day.endsAt, now),
    ) ?? null
  );
}
