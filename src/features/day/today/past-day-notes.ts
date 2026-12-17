import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import type { StationClose } from "./closeout";

/**
 * What a past day's station adds, since a day read later cannot leave these unsaid:
 * - `crewNotCounted`: crew sailed and the closing count never took them.
 * - `countedLaterOn`: the closing mark fell on a later shop day.
 * - `notBackDive`: a diver was once recorded not back after this dive and later resolved.
 */
export type PastDayStationNotes = {
  countedLaterOn: CalendarDate | null;
  crewNotCounted: boolean;
  notBackDive: number | null;
};

export function pastDayStationNotes({
  close,
  day,
  timeZone,
  closedAt,
  notBackDive,
}: {
  close: StationClose;
  day: CalendarDate;
  timeZone: string;
  closedAt: Date | null;
  notBackDive: number | null;
}): PastDayStationNotes {
  const countedOn = closedAt ? calendarDateInTimezone(closedAt, timeZone) : null;
  return {
    countedLaterOn: countedOn && countedOn > day ? countedOn : null,
    crewNotCounted:
      close.status !== "not_departed" && close.crewSailed > 0 && !close.crewAccountedFor,
    notBackDive: close.gapReason === "missing_diver" ? null : notBackDive,
  };
}
