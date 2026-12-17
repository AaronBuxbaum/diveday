/**
 * `Promise.allSettled` with a ceiling on in-flight items. A day's paper packet is about forty queries per departure against a pool of five to ten (`getDbPoolConfig`), so a few boats at a time keeps the app reachable while a captain prints.
 * Tested: results keep the caller's order, and it never rejects, so one deleted departure's `notFound()` cannot turn the day into a 404.
 */
export async function settleWithLimit<Item, Value>(
  items: readonly Item[],
  limit: number,
  work: (item: Item, index: number) => Promise<Value>,
): Promise<PromiseSettledResult<Value>[]> {
  if (limit < 1) throw new RangeError(`settleWithLimit: limit must be at least 1, got ${limit}`);
  const results: PromiseSettledResult<Value>[] = new Array(items.length);
  let next = 0;
  // `next` is read and incremented with no await between, so two workers cannot claim the same index.
  const worker = async () => {
    for (;;) {
      const index = next;
      if (index >= items.length) return;
      next += 1;
      const item = items[index] as Item;
      try {
        results[index] = { status: "fulfilled", value: await work(item, index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
