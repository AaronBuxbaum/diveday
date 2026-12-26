import { and, eq, lt, or } from "drizzle-orm";
import { notificationSendQueue } from "@/db/schema";
import { DAY_MS } from "@/lib/time/clock";
import { shopTicksWithin } from "@/lib/time/cron-schedule";

/**
 * Passes a `sealed_payload_unreadable` row is re-offered for: a fortnight of them, so someone can restore a rotated
 * `SECRET_ENCRYPTION_KEY`. Counted in `recovery_attempts`; the last pass writes the row off.
 */
export const UNREADABLE_RETRY_MAX_ATTEMPTS = shopTicksWithin(14 * DAY_MS);

/**
 * The rows a pass is allowed to claim.
 *
 * `queued` is the ordinary arm. The second: a row
 * parked as `sealed_payload_unreadable` is *waiting for a restored key*, not
 * finished, and until this predicate existed nothing anywhere moved it back.
 * The payload and handles that branch keeps sat there with no path back, and
 * its written promise — "a restored key can still drain it" —
 * was true of no code path in this file.
 *
 * One error code and nothing else, because every other `failed` row has
 * already dropped its payload: re-offering one would claim a row the
 * `missing_payload` branch immediately re-fails, which is churn dressed as
 * recovery.
 *
 * **The bound is on `recovery_attempts`, not on `attempts`** — the passes this
 * arm has already spent looking for a key, rather than every pass that ever
 * claimed the row. It must not share one column with the transient bound.
 *
 * **The attempts bound is in the predicate, not in the loop**, for the reason
 * `retryPendingProcessorErasures` (src/features/records/processor-erasure.ts) writes down: a
 * parked row keeps a `next_attempt_at` and sits near the head of this
 * oldest-first, limited scan, so filtering after the LIMIT would let a handful
 * of permanently-dead rows crowd out every genuinely due one.
 */
export function drainableStatus() {
  return or(
    eq(notificationSendQueue.status, "queued"),
    and(
      eq(notificationSendQueue.status, "failed"),
      eq(notificationSendQueue.errorCode, "sealed_payload_unreadable"),
      lt(notificationSendQueue.recoveryAttempts, UNREADABLE_RETRY_MAX_ATTEMPTS),
    ),
  );
}
