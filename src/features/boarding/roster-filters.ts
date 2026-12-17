import type { ReadinessResult } from "@/lib/boarding/readiness";

/**
 * The queue's rule: only `status === "blocked"`; an absent readiness row is not blocked here. Failing open
 * is fine: the manifest and the engine fail closed on missing evidence, and nothing gates on this.
 */
export function rosterRowIsBlocked(readiness: ReadinessResult | undefined): boolean {
  return readiness?.status === "blocked";
}
