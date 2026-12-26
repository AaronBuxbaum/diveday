import { HOUR_MS } from "./clock";

/**
 * The platform's scheduling grain, in one place. The shop tick below is the only
 * thing that drains the notification queue, so its interval is the floor on how
 * soon a failed message is tried again; consumers derive their bounds from here.
 */

/**
 * The daily tick as a crontab expression, for the places that must hand the
 * schedule to something else verbatim — Sentry's Cron Monitor, which uses it
 * to decide when a check-in is *missing* and is therefore the dead-man's
 * switch on this whole cadence.
 *
 * `src/lib/time/cron-schedule.test.ts` asserts this equals config/crons.json's entry, so
 * the "must stay in lockstep with config/crons.json" instruction that was previously
 * only a comment is now a failing test if the two drift.
 */
export const DAILY_TICK_CRONTAB = "7 14 * * *";

/**
 * **The shop tick: every three hours, at `:00`** (`/api/cron/shop-tick`).
 * Every shop cadence is one of its scans (`src/features/platform/shop-tick`), so this
 * is the one schedule a shop's day is served on: platform cadences are UTC
 * routes of their own, shop cadences are this tick. `:00` because the
 * minimum-head-count decision is printed on the booking page, and the tick
 * lands on it to within three hours (ADR
 * 20260813-minimum-head-count-departures). Mirrors config/crons.json;
 * `cron-schedule.test.ts` fails if the two drift.
 */
export const SHOP_TICK_CRONTAB = "0 */3 * * *";

/** Milliseconds between two consecutive shop ticks. */
export const SHOP_TICK_INTERVAL_MS = 3 * HOUR_MS;

/** The first shop tick at or after `instant`; the ticks divide the UTC day evenly, so they divide the epoch. */
export function nextShopTickAtOrAfter(instant: Date): Date {
  return new Date(Math.ceil(instant.getTime() / SHOP_TICK_INTERVAL_MS) * SHOP_TICK_INTERVAL_MS);
}

/** How many shop ticks fit in `windowMs`: the attempts a wall-clock retry budget buys. */
export function shopTicksWithin(windowMs: number): number {
  return Math.max(1, Math.floor(windowMs / SHOP_TICK_INTERVAL_MS));
}
