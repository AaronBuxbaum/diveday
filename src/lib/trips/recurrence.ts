/**
 * Recurring-trip cadence math (docs/architecture/decisions/20260810-open-ended-recurring-trips.md):
 * a cadence week fires on a set of weekdays (iCalendar `BYDAY`), and an
 * open-ended series is generated for a window, so rolling it forward is
 * idempotent. Occurrences are shop-local calendar dates; the caller shifts a
 * template by whole days, so 07:30 stays 07:30 across DST.
 */

import {
  type CalendarDate,
  calendarDateWeekday,
  calendarDaysBetween,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";

/** One frequency: a weekday set plus a week interval expresses daily and every-N-weeks too. */
export type TripRecurrenceFrequency = "weekly";

export const MIN_INTERVAL_WEEKS = 1;
export const MAX_INTERVAL_WEEKS = 8;

/** How far ahead a series is materialized (`rollSeriesForward`); not a limit on the series. */
export const SERIES_HORIZON_DAYS = 120;

/**
 * A runaway guard on one generation pass; never binds today. It truncates to
 * the earliest dates rather than failing. Widening `SERIES_HORIZON_DAYS` past it
 * requires raising this, or a daily run silently stops short of the horizon.
 */
export const MAX_OCCURRENCES_PER_ROLL = 400;

/** Weekdays a cadence fires on as a bitmask, bit 0 Sunday (as `Date#getUTCDay`). A code, not a word. */
export type WeekdaySet = number;

/** Stable export codes (iCalendar, lowercased); on-screen names come from `Intl`. */
export const WEEKDAY_EXPORT_CODES = ["su", "mo", "tu", "we", "th", "fr", "sa"] as const;

/** Every day of the week — what "daily" is, expressed in the one model. */
export const EVERY_WEEKDAY: WeekdaySet = 0b111_1111;

/** The bit standing for one weekday, 0 = Sunday … 6 = Saturday. */
function weekdayBit(weekday: number): number {
  return 1 << weekday;
}

/** A weekday set from a list of day numbers; unknown days are ignored. */
export function weekdaySetFrom(weekdays: Iterable<number>): WeekdaySet {
  let set = 0;
  for (const day of weekdays) {
    if (Number.isInteger(day) && day >= 0 && day <= 6) set |= weekdayBit(day);
  }
  return set;
}

/** The days in a set, ascending from Sunday — for rendering and for tests. */
export function weekdaysIn(set: WeekdaySet): number[] {
  const days: number[] = [];
  for (let day = 0; day <= 6; day += 1) if (set & weekdayBit(day)) days.push(day);
  return days;
}

/** True when the set fires on the given weekday. */
export function weekdaySetHas(set: WeekdaySet, weekday: number): boolean {
  return (set & weekdayBit(weekday)) !== 0;
}

/** A set is usable only if it is an integer naming at least one real weekday. */
export function isValidWeekdaySet(set: WeekdaySet): boolean {
  return Number.isInteger(set) && set > 0 && set <= EVERY_WEEKDAY;
}

/** Which weekdays and how many weeks apart; the phase comes from the series' anchor. */
export type WeeklyPattern = {
  /** Weeks between firing weeks: 1 for every week, 2 for every other week. */
  intervalWeeks: number;
  weekdays: WeekdaySet;
};

/** True when the pattern is inside the supported bounds. */
export function isValidWeeklyPattern(pattern: WeeklyPattern): boolean {
  return (
    Number.isInteger(pattern.intervalWeeks) &&
    pattern.intervalWeeks >= MIN_INTERVAL_WEEKS &&
    pattern.intervalWeeks <= MAX_INTERVAL_WEEKS &&
    isValidWeekdaySet(pattern.weekdays)
  );
}

/** The Sunday that opens the week a date sits in — the phase reference below. */
function weekStart(date: CalendarDate): CalendarDate {
  return shiftCalendarDate(date, -calendarDateWeekday(date));
}

export type OccurrenceWindow = {
  /** The date weeks are counted from; not necessarily an occurrence. */
  anchorDate: CalendarDate;
  pattern: WeeklyPattern;
  /** Inclusive window start; dates before `anchorDate` are never proposed. */
  from: CalendarDate;
  /** Inclusive window end. */
  through: CalendarDate;
  /** Last date the series may ever fire on; null/undefined for an open-ended one. */
  endsOn?: CalendarDate | null;
};

/**
 * Every date the series fires on inside a window, in order. Pure, so a nightly
 * roll re-asks and skips what exists. `null` only for an unusable pattern, so
 * a caller never quietly generates nothing. Walks day by day: no stride to get
 * wrong at a month boundary.
 */
export function seriesOccurrenceDates(window: OccurrenceWindow): CalendarDate[] | null {
  if (!isValidWeeklyPattern(window.pattern)) return null;
  const start = window.from > window.anchorDate ? window.from : window.anchorDate;
  const last = window.endsOn && window.endsOn < window.through ? window.endsOn : window.through;
  if (start > last) return [];

  const dates: CalendarDate[] = [];
  for (
    let date = start;
    date <= last && dates.length < MAX_OCCURRENCES_PER_ROLL;
    date = shiftCalendarDate(date, 1)
  ) {
    if (firesOn(window, date)) dates.push(date);
  }
  return dates;
}

/** The cadence a series runs on, without a window — what `seriesFiresOn` asks about. */
export type SeriesCadence = {
  anchorDate: CalendarDate;
  pattern: WeeklyPattern;
  endsOn?: CalendarDate | null;
};

/**
 * Does this cadence fire on this date? Shares `firesOn` with the generator so
 * the two cannot disagree. A question about the slot: a dragged instance keeps
 * its cadence date. False for an unusable cadence.
 */
export function seriesFiresOn(cadence: SeriesCadence, date: CalendarDate): boolean {
  if (!isValidWeeklyPattern(cadence.pattern)) return false;
  if (date < cadence.anchorDate) return false;
  if (cadence.endsOn && date > cadence.endsOn) return false;
  return firesOn(cadence, date);
}

/**
 * The phase rule: weeks counted from the Sunday opening the anchor's week, so
 * a Sunday-plus-Monday fortnightly run keeps both days in one fortnight.
 */
function firesOn(cadence: SeriesCadence, date: CalendarDate): boolean {
  if (!weekdaySetHas(cadence.pattern.weekdays, calendarDateWeekday(date))) return false;
  const weekIndex = Math.floor(calendarDaysBetween(weekStart(cadence.anchorDate), date) / 7);
  return weekIndex % cadence.pattern.intervalWeeks === 0;
}

/** The cadence a `recurrenceSummary` reads as; a code, not a sentence. */
export type RecurrenceCadence = "daily" | "weekly" | "everyNWeeks";

export type RecurrenceSummary = {
  cadence: RecurrenceCadence;
  /** Only meaningful when `cadence` is `"everyNWeeks"`. */
  intervalWeeks: number;
  /** Ascending day numbers, 0 = Sunday; empty is impossible for a valid series. */
  weekdays: number[];
  /** The last date the series may fire on, or null when it keeps going. */
  endsOn: CalendarDate | null;
};

/**
 * The staff "Repeats every Mon & Thu" line as codes; rendered by
 * `recurrenceSummaryText` (`src/i18n/series-sentences.ts`). No trip count: an
 * open-ended series has none.
 */
export function recurrenceSummary(series: {
  intervalWeeks: number;
  weekdays: WeekdaySet;
  endsOn?: CalendarDate | null;
}): RecurrenceSummary {
  const everyWeek = series.intervalWeeks === 1;
  return {
    cadence:
      everyWeek && series.weekdays === EVERY_WEEKDAY
        ? "daily"
        : everyWeek
          ? "weekly"
          : "everyNWeeks",
    intervalWeeks: series.intervalWeeks,
    weekdays: weekdaysIn(series.weekdays),
    endsOn: series.endsOn ?? null,
  };
}
