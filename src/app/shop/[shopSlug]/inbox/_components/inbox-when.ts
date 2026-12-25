import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatNearDay, formatShortDate, formatTime, formatWeekdayTime } from "@/lib/time/format";

type When = { now: Date; locale: string; timezone: string; t: StaffTranslator };

/** When a message arrived: "Today, 7:00 AM" within a day of now, "Oct 22, 8:30 AM" further out. */
export function receivedWhen(at: Date, { now, locale, timezone, t }: When): string {
  const day = formatNearDay(at, now, locale, timezone) ?? formatShortDate(at, locale, timezone);
  return t("inbox.nearStamp", { day, time: formatTime(at, locale, timezone) });
}

/** The seat's departure, mid-sentence: "today 1:30 PM", or "Saturday 8:00 AM". */
export function seatWhen(at: Date, { now, locale, timezone, t }: When): string {
  const day = formatNearDay(at, now, locale, timezone, { lead: false });
  return day
    ? t("inbox.nearSeat", { day, time: formatTime(at, locale, timezone) })
    : formatWeekdayTime(at, locale, timezone);
}
