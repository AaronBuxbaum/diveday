import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { isoWeekKeyUTC } from "@/lib/time/iso-week";

/**
 * One ISO-8601 week in UTC: a cron firing more than once a week is a no-op, and one pass computes one
 * key for every shop.
 */

/** "2026-W32" for any instant inside that ISO week (UTC). */
export function backupPeriodKey(now: Date): string {
  return isoWeekKeyUTC(now);
}

export function backupRunDate(now: Date): string {
  return calendarDateInTimezone(now, "UTC");
}

/**
 * `exports/<YYYY-MM-DD>/<shop-slug>.zip`, date first so the freshness watchdog, a different AWS principal
 * (the uploader is write-only), reads run dates from one delimited `ListObjectsV2`. A same-day re-run adds a
 * version in the versioned bucket.
 */
export function platformBackupObjectKey(runDate: string, shopSlug: string): string {
  return `exports/${runDate}/${shopSlug}.zip`;
}

/** Counts only, never shop names. */
export type PlatformBackupCensus = {
  shops: number;
  stored: number;
  /** Shops whose bundle build or upload raised. */
  failed: number;
  /** Shops never started because the soft deadline came first. */
  skipped: number;
};

/**
 * The one object per run that says how big it should have been. The counts are in the key because the
 * watchdog may only list, never read (`infra/lib/backup-freshness.test.ts`), so a truncated pass is visible
 * without a new grant. The body is for an operator in the console. It never ends `.zip`, so it is never
 * counted as a bundle.
 */
export function platformBackupCensusKey(runDate: string, census: PlatformBackupCensus): string {
  const { shops, stored, failed, skipped } = census;
  return `exports/${runDate}/_run.shops-${shops}.stored-${stored}.failed-${failed}.skipped-${skipped}`;
}

/** The reference parse for the watchdog's inline Lambda regex; `infra/lib/backup-freshness.test.ts` asserts they agree. */
export function parsePlatformBackupCensusKey(key: string): PlatformBackupCensus | null {
  const match = /_run\.shops-(\d+)\.stored-(\d+)\.failed-(\d+)\.skipped-(\d+)$/.exec(key);
  if (!match) return null;
  return {
    shops: Number(match[1]),
    stored: Number(match[2]),
    failed: Number(match[3]),
    skipped: Number(match[4]),
  };
}

/** A distinct key per delivery, so an out-of-order upload never replaces a newer backup. */
export type BackupObjectAttempt =
  | { trigger: "scheduled"; attemptNumber: number }
  | { trigger: "manual"; deliveryId: string };

export function backupObjectKey(
  prefix: string,
  shopSlug: string,
  periodKey: string,
  attempt: BackupObjectAttempt,
): string {
  const cleaned = prefix.replace(/^\/+|\/+$/g, "");
  const suffix =
    attempt.trigger === "scheduled"
      ? `-attempt-${attempt.attemptNumber}`
      : `-manual-${attempt.deliveryId}`;
  const name = `diveday-backup-${shopSlug}-${periodKey}${suffix}.zip`;
  return cleaned ? `${cleaned}/${name}` : name;
}
