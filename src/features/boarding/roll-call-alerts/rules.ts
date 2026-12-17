import type { RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import { AFTER_DIVE_GAP_REASONS } from "@/lib/boarding/roll-call-gaps";
import { HOUR_MS, MINUTE_MS } from "@/lib/time/clock";

/**
 * A roll call still open after the boat should be home: the owners hear by email, every device following
 * the manifest by push, and the shore contact by email with consent (H-20261014-stale-roll-call-recipients), once per departure. It never
 * closes, reopens or gates anything. "Open" is `listRollCallGaps`'s answer, kept to its after-dive
 * reasons: a dock count left unfinished is paperwork.
 */

/** The earliest an alert can go, not when it does. */
export const STALE_ROLL_CALL_AFTER_MS = 30 * MINUTE_MS;

/** An alert about yesterday's boat (after a deploy or a downed cron) is news nobody can act on. */
export const STALE_ROLL_CALL_LOOKBACK_MS = 24 * HOUR_MS;

export function staleRollCallAlertDue(input: {
  endsAt: Date;
  alertedAt: Date | null;
  now: Date;
}): boolean {
  if (input.alertedAt !== null) return false;
  const since = input.now.getTime() - input.endsAt.getTime();
  return since >= STALE_ROLL_CALL_AFTER_MS && since <= STALE_ROLL_CALL_LOOKBACK_MS;
}

/** The gap reasons that mean somebody may still be in the water — the only ones that alert. */
export function isStaleRollCallReason(reason: RollCallGapReason): boolean {
  return AFTER_DIVE_GAP_REASONS.has(reason);
}

export function isMissingReason(reason: RollCallGapReason): boolean {
  return reason === "missing_diver" || reason === "missing_crew";
}
