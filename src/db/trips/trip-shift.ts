import { shiftInstantByWallTimeDelta, utcToWallTime, wallTimeDeltaMs } from "@/lib/time/zoned";

/** Shift every instant by the same wall-clock delta in the shop's zone (DST-safe); exported so the move preview cannot drift. */
export function tripShiftPlan(existingStartsAt: Date, newStartsAt: Date, timeZone: string) {
  const deltaMs = wallTimeDeltaMs(
    utcToWallTime(existingStartsAt, timeZone),
    utcToWallTime(newStartsAt, timeZone),
  );
  return (date: Date) => shiftInstantByWallTimeDelta(date, deltaMs, timeZone);
}
