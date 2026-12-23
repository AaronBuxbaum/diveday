/**
 * A bounded, expiring per-process map. Timed on a monotonic counter, not the app clock, because
 * the e2e fleet freezes that clock; nothing is shared between instances, so answers may be `ttlMs` stale.
 */
export class TtlLru<V> {
  private readonly entries = new Map<string, { value: V; storedAt: number }>();

  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(maxEntries: number, ttlMs: number, now: () => number = () => performance.now()) {
    if (maxEntries < 1) throw new RangeError(`TtlLru: maxEntries must be at least 1`);
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (this.now() - entry.storedAt >= this.ttlMs) return undefined;
    // Re-inserted so Map's insertion order is recency order.
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { value, storedAt: this.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

type AsyncEntry<V> = { expiresAt: number; value: Promise<V> };

/** A bounded cache for async values; the entry is installed before the loader settles, so callers share it. */
export class AsyncTtlCache<K, V> {
  private readonly entries = new Map<K, AsyncEntry<V>>();

  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(maxEntries: number, now: () => number) {
    if (maxEntries < 1) throw new RangeError(`AsyncTtlCache: maxEntries must be at least 1`);
    this.maxEntries = maxEntries;
    this.now = now;
  }

  getOrLoad(
    key: K,
    load: () => Promise<V>,
    options: {
      ttlMs: number;
      /** Return a TTL to start at settlement, or `undefined` to keep request-start expiry. */
      ttlForValue?: (value: V) => number | undefined;
      shouldCache?: (value: V) => boolean;
    },
  ): Promise<V> {
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > this.now()) return cached.value;
    if (cached) this.entries.delete(key);

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    const entry: AsyncEntry<V> = { expiresAt: this.now() + options.ttlMs, value: load() };
    this.entries.set(key, entry);
    void entry.value.then(
      (value) => {
        if (this.entries.get(key) !== entry) return;
        if (options.shouldCache?.(value) === false) {
          this.entries.delete(key);
          return;
        }
        const settledTtlMs = options.ttlForValue?.(value);
        if (settledTtlMs !== undefined) entry.expiresAt = this.now() + settledTtlMs;
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
      },
    );
    return entry.value;
  }

  get size(): number {
    return this.entries.size;
  }
}
