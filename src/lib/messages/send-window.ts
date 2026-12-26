import { utcToWallTime } from "@/lib/time/zoned";
import type { Notification } from "./notifications";

/** Every message kind this app can send, from the one place that enumerates them. */
export type SendableKind = Notification["kind"];

/**
 * When a shop's automated messages may reach a diver's phone: the shop's civil hours, never the
 * diver's, one fixed window for every shop (ADR 20261001-logbook). A 3 AM text gets a shop's number
 * marked as spam and its WhatsApp sender throttled.
 */
export type SendWindow = {
  /** First hour a message may go out, shop-local, 0–23. Inclusive. */
  startHour: number;
  /** First hour it may not, shop-local, 1–24. Exclusive, so 20 means "up to 19:59". */
  endHour: number;
};

/** 08:00–20:00 shop time. */
export const DEFAULT_SEND_WINDOW: SendWindow = { startHour: 8, endHour: 20 };

/**
 * The kinds sent whatever the hour, named so "decided" differs from "forgot": both cancellations,
 * which a diver would rather be woken for than drive to the dock.
 */
export const QUIET_HOURS_EXEMPT_KINDS: ReadonlySet<SendableKind> = new Set<SendableKind>([
  "trip_blowout",
  "trip_minimum_not_met",
]);

/** Whether `now` is inside the window in shop wall-clock time; `utcToWallTime` keeps DST from drifting it. */
export function isWithinSendWindow(now: Date, timeZone: string): boolean {
  const { startHour, endHour } = DEFAULT_SEND_WINDOW;
  const { hour } = utcToWallTime(now, timeZone);
  return hour >= startHour && hour < endHour;
}

/**
 * May this kind go to a diver now? Holding is safe: a reminder's bucket always contains a whole window
 * and a recap has no upper bound. Requires a cron that lands in every zone's window.
 */
export function maySendNow(kind: SendableKind, now: Date, timeZone: string): boolean {
  return QUIET_HOURS_EXEMPT_KINDS.has(kind) || isWithinSendWindow(now, timeZone);
}
