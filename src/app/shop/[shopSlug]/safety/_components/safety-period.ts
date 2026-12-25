import {
  addMonths,
  clampMonth,
  compareMonths,
  type MonthRef,
  monthKey,
  parseMonthKey,
} from "@/lib/time/calendar";
import { utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";

/** The month or year `?month=` / `?year=` names, held between the shop's first and today's, and its neighbors. */
export function safetyPeriod({
  month,
  year: yearRaw,
  earliest,
  today: thisMonth,
  timeZone,
}: {
  month: string | undefined;
  year: string | undefined;
  /** When the shop's first reported departure left, or null before one has. */
  earliest: Date | null;
  today: MonthRef;
  timeZone: string;
}) {
  const earliestWall = earliest ? utcToWallTime(earliest, timeZone) : null;
  const floor: MonthRef =
    earliestWall &&
    compareMonths({ year: earliestWall.year, month: earliestWall.month }, thisMonth) < 0
      ? { year: earliestWall.year, month: earliestWall.month }
      : thisMonth;
  // No later than this month: nothing has come back from a month not yet sailed.
  const parsed = parseMonthKey(month) ?? thisMonth;
  const current = clampMonth(compareMonths(parsed, thisMonth) > 0 ? thisMonth : parsed, floor);
  const isThisMonth = compareMonths(current, thisMonth) === 0;
  // **The year the insurer renews on**: `?year=` reads
  // the same figures over the whole year, one page for the broker instead of
  // twelve, floored at the shop's first year and never past this one.
  const year = safetyYear(yearRaw, floor.year, thisMonth.year);
  const prevKey = year
    ? year.number > floor.year
      ? `year=${year.number - 1}`
      : null
    : compareMonths(current, floor) > 0
      ? `month=${monthKey(addMonths(current, -1))}`
      : null;
  const nextKey = year
    ? year.isThisYear
      ? null
      : `year=${year.number + 1}`
    : isThisMonth
      ? null
      : `month=${monthKey(addMonths(current, 1))}`;
  return { year, current, isThisMonth, prevKey, nextKey };
}

/**
 * `?year=` parsed, never trusted: four digits between the shop's first year and
 * this one, or no year at all (the month view).
 */
function safetyYear(raw: string | undefined, firstYear: number, thisYear: number) {
  const number = raw && /^\d{4}$/.test(raw) ? Number(raw) : null;
  if (number === null || number < firstYear || number > thisYear) return null;
  return {
    number,
    isThisYear: number === thisYear,
    bounds: (timeZone: string) => ({
      from: wallTimeToUtc({ year: number, month: 1, day: 1, hour: 0, minute: 0 }, timeZone),
      to: wallTimeToUtc({ year: number + 1, month: 1, day: 1, hour: 0, minute: 0 }, timeZone),
    }),
  };
}
