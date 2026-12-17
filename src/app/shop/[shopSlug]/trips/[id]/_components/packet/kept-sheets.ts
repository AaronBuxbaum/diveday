/**
 * **The sheets a document actually holds**, given one settled result per departure asked for. It is
 * exported and pure so that rule has a test, because the race that produces it cannot be staged in
 * a browser.
 */
export function keptSheets<T>(
  results: readonly PromiseSettledResult<T | null>[],
  ids: readonly string[],
): { id: string; packet: T }[] {
  return results.flatMap((result, index) =>
    result.status === "fulfilled" && result.value ? [{ id: ids[index], packet: result.value }] : [],
  );
}
