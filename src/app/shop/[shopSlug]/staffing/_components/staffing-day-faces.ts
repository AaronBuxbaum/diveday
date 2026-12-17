import type { StaffWeekDay } from "@/features/crew-and-boats/staffing-week";
import { calendarDateToUtcMidnight } from "@/lib/time/calendar-date";
import { formatDayParts, formatShortDate } from "@/lib/time/format";

/** The week's seven column heads, for the screen's grid and the printed rota alike. */
export function weekDayFaces(days: readonly StaffWeekDay[], locale: string) {
  return days.map((day) => {
    const instant = calendarDateToUtcMidnight(day.date);
    const parts = formatDayParts(instant, locale, "UTC");
    return { ...day, ...parts, label: formatShortDate(instant, locale, "UTC") };
  });
}
