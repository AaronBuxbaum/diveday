import { formatTime } from "@/lib/time/format";
import { toDateInputValue, utcToWallTime } from "@/lib/time/zoned";

export function shopDay(date: Date, timeZone: string): string {
  return toDateInputValue(utcToWallTime(date, timeZone));
}

export function at(date: Date, timeZone: string, locale: string): string {
  return formatTime(date, locale, timeZone);
}
