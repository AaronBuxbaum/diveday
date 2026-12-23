import { mustExist } from "@/lib/platform/must-exist";

/**
 * **The sheets a document actually holds**: the packets that resolved to something, given one
 * settled result per departure asked for, so a departure deleted mid-request drops out instead of
 * failing the whole day's paper. Pure, so the race it answers has a test.
 */
export function keptSheets<T>(
  results: readonly PromiseSettledResult<T | null>[],
  ids: readonly string[],
): { id: string; packet: T }[] {
  return results.flatMap((result, index) =>
    result.status === "fulfilled" && result.value
      ? [{ id: mustExist(ids[index], "a departure for every sheet"), packet: result.value }]
      : [],
  );
}
