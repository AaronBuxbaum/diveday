/**
 * The shop's clock: one frozen value minted per request (or per shop in a cron loop) that every "what
 * time is it here" question reads, so no two derivations disagree about the instant. `day` is DST-safe,
 * `from` inclusive, `to` exclusive. A domain function takes a clock rather than `(now, timeZone)`.
 */

import { maySendNow, type SendableKind } from "@/lib/messages/send-window";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds, utcToWallTime, type WallTime } from "@/lib/time/zoned";

export type ShopClock = Readonly<{
  now: Date;
  timeZone: string;
  today: CalendarDate;
  day: Readonly<{ from: Date; to: Date }>;
  wall: Readonly<WallTime>;
  maySend: (kind: SendableKind) => boolean;
}>;

/** `now` defaults to the application clock. */
export function shopClock(shop: { timezone: string }, now: Date = nowDate()): ShopClock {
  const timeZone = shop.timezone;
  const instant = new Date(now.getTime());
  const bounds = shopDayBounds(instant, timeZone);
  return Object.freeze({
    now: instant,
    timeZone,
    today: calendarDateInTimezone(instant, timeZone),
    day: Object.freeze({ from: bounds.from, to: bounds.to }),
    wall: Object.freeze(utcToWallTime(instant, timeZone)),
    maySend: (kind: SendableKind) => maySendNow(kind, instant, timeZone),
  });
}
