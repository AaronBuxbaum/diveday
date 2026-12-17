import { eq, lte } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { notificationRateLimitState } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";

/**
 * "Was this alert already sent this period?" The send queue's unique key does not answer it: a row enters that queue only on a failed, retryable send, so successful sends would repeat daily.
 * Reuses `notification_rate_limit_state` (as `claimFounderDigest` does): no migration for a monitor meant to be cheap.
 * One statement: `ON CONFLICT DO UPDATE … WHERE next_allowed_at <= now` takes only an expired claim, so overlapping runs cannot both win.
 */

/** `true`: send. `false`: already held this period. A caller may treat a throw as "send anyway"; a duplicate costs less than a missed alert. */
export async function claimUsageAlert(
  db: AppDb,
  key: string,
  until: Date,
  now: Date = nowDate(),
): Promise<boolean> {
  const [claimed] = await db
    .insert(notificationRateLimitState)
    .values({ key, nextAllowedAt: until })
    .onConflictDoUpdate({
      target: notificationRateLimitState.key,
      set: { nextAllowedAt: until },
      setWhere: lte(notificationRateLimitState.nextAllowedAt, now),
    })
    .returning({ key: notificationRateLimitState.key });
  return claimed !== undefined;
}

/** Without this, a failed send spends the period's alert and the ceiling stays silent all month. Claim before sending; release after a failure. */
export async function releaseUsageAlert(db: AppDb, key: string): Promise<void> {
  await db.delete(notificationRateLimitState).where(eq(notificationRateLimitState.key, key));
}
