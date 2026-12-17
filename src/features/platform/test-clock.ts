/**
 * Shared by `/api/test/clock` (forward only) and `/api/test/reset` (back to the boot instant).
 * The boot instant lives in `DIVEDAY_CLOCK_BOOT`, not a module variable: each route is its own bundle. `src/lib/time/clock.ts` refuses the override with a real `DATABASE_URL`.
 */

type Env = Record<string, string | undefined>;

const BOOT_KEY = "DIVEDAY_CLOCK_BOOT";

export function moveServerClock(instant: Date, env: Env = process.env): void {
  if (env[BOOT_KEY] === undefined) env[BOOT_KEY] = env.DIVEDAY_CLOCK ?? "";
  env.DIVEDAY_CLOCK = instant.toISOString();
}

/** True when it had moved. */
export function restoreBootClock(env: Env = process.env): boolean {
  const boot = env[BOOT_KEY];
  if (boot === undefined) return false;
  if (boot === "") delete env.DIVEDAY_CLOCK;
  else env.DIVEDAY_CLOCK = boot;
  delete env[BOOT_KEY];
  return true;
}
