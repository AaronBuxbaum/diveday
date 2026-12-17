import { type LogContext, log } from "@/lib/platform/log";

/**
 * Was a `"use cache"` entry reused? (docs/architecture/performance-budgets.md, "Runtime caches"). A scope stamps when it computed (`cacheStamp()`), and the caller reports the age (`reportCacheRead`).
 * Wall time from `performance`, not the app clock: the e2e harness freezes `nowMs()`, which would read every hit as a miss.
 */

type GenerationGlobal = typeof globalThis & { __divedayShopRowsCacheGeneration?: number };

/** Part of the cache key. Always 0 in a deployment; e2e routes that rewrite a shop's rows bump it so a test reads what it seeded. On `globalThis` so every bundle sees one value. */
export function shopRowsCacheGeneration(): number {
  return (globalThis as GenerationGlobal).__divedayShopRowsCacheGeneration ?? 0;
}

export function expireShopRowsCaches(): void {
  const shared = globalThis as GenerationGlobal;
  shared.__divedayShopRowsCacheGeneration = shopRowsCacheGeneration() + 1;
}

/** A value younger than this was computed during the render that reads it. */
const SAME_RENDER_MS = 2_000;

export function cacheStamp(): number {
  return Math.round(performance.timeOrigin + performance.now());
}

export function cacheReadOutcome(
  computedAtMs: number,
  readAtMs: number,
): { outcome: "hit" | "miss"; ageS: number } {
  const ageMs = Math.max(0, readAtMs - computedAtMs);
  return {
    outcome: ageMs < SAME_RENDER_MS ? "miss" : "hit",
    ageS: ageMs < SAME_RENDER_MS ? 0 : Math.round(ageMs / 1000),
  };
}

/** `context` is ids only. */
export function reportCacheRead(
  cache: string,
  computedAtMs: number,
  context: LogContext = {},
  readAtMs: number = cacheStamp(),
): void {
  log("cache.read", "info", { cache, ...cacheReadOutcome(computedAtMs, readAtMs), ...context });
}
