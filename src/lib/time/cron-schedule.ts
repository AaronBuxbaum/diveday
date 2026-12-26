import deployed from "../../../config/crons.json";
import { HOUR_MS } from "./clock";

/**
 * The platform's scheduling grain, in one place. The shop tick below is the only
 * thing that drains the notification queue, so its interval is the floor on how
 * soon a failed message is tried again; consumers derive their bounds from here.
 */

export type CronId = keyof typeof deployed.crons;

export function cronSchedule(id: CronId): string {
  return deployed.crons[id];
}

function hoursBetweenRuns(id: CronId): number {
  const step = /^\*\/(\d+)$/.exec(cronSchedule(id).split(" ")[1] ?? "");
  if (!step) throw new Error(`the ${id} hour field is not */N`);
  return Number(step[1]);
}

/** Milliseconds between two consecutive shop ticks. */
export const SHOP_TICK_INTERVAL_MS = hoursBetweenRuns("shop-tick") * HOUR_MS;

/** The first shop tick at or after `instant`; the ticks divide the UTC day evenly, so they divide the epoch. */
export function nextShopTickAtOrAfter(instant: Date): Date {
  return new Date(Math.ceil(instant.getTime() / SHOP_TICK_INTERVAL_MS) * SHOP_TICK_INTERVAL_MS);
}

/** How many shop ticks fit in `windowMs`: the attempts a wall-clock retry budget buys. */
export function shopTicksWithin(windowMs: number): number {
  return Math.max(1, Math.floor(windowMs / SHOP_TICK_INTERVAL_MS));
}
