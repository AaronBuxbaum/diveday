import { getDb } from "@/db/client";
import { cronRoute } from "@/features/platform/cron-route";
import { sentry } from "@/features/platform/sentry-server";
import {
  backupRunDate,
  claimPlatformBackupShop,
  finishPlatformBackupShop,
  listShopsForPlatformBackup,
  platformBackupConfigFromEnvironment,
  runPlatformBackup,
  storePlatformBackupCensus,
} from "@/features/records/backup-export";
import { toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { publicAppUrl } from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/**
 * Same ceiling as the shop-owned pass: a bundle is real megabytes for a photo-heavy shop and the
 * upload crosses the network.
 */
export const maxDuration = 300;

/** Stop starting new shops once this much of the slot is gone. */
const SOFT_DEADLINE_MS = 240_000;

/**
 * The weekly DiveDay-side logical export (ADR 20260812-platform-backup-runner,
 * closing the `TODO(owner)` that left docs/engineering/backup-and-restore-runbook.md
 * §2 a documented capability rather than a running backup).
 *
 * For every non-demo shop: build the full export bundle -- the same artifact
 * the staff download and the shop-owned backup produce -- and PUT it to
 * DiveDay's own private, versioned bucket at `exports/<date>/<slug>.zip`.
 *
 * Three properties worth stating because they are what make this safe to run
 * unattended:
 *
 *  - **One shop's failure never costs another its backup.** Every per-shop
 *    error is a code in the outcome list, never a throw.
 *  - **It is idempotent.** Object keys are deterministic per run date and the
 *    bucket is versioned, so a retried or double-fired pass overwrites its own
 *    objects additively. Every invocation attempts all shops it can admit; the
 *    database checkpoint only rotates admission order.
 *  - **It never reports success it cannot see.** The uploader credential has no
 *    `ListBucket`, so this route knows only that each PUT was accepted. Whether
 *    the week's bundles are actually *there* is answered by the watchdog in
 *    infra/ §19, from a different principal, on a different schedule.
 *
 * Fails closed like the other crons: `CRON_SECRET` must be configured and
 * presented as a bearer token, or the endpoint answers 503 (unconfigured) /
 * 401 (wrong or missing token) and stores nothing. The auth gate runs *before*
 * the Sentry check-in so an unauthorized probe can never tell the monitor the
 * backup happened.
 */
export const GET = cronRoute({
  id: "platform-backup",
  // A weekly backup running hours late is not an incident; `maxRuntime` sits above `maxDuration`.
  crontab: "7 5 * * 1",
  checkinMargin: 240,
  maxRuntime: 10,
  signals: {
    complete: null,
    failed: "cron_platform_backup.pass_failed",
    sentryScan: "platform_backup_bootstrap",
    unavailable: "backup_unavailable",
  },
  // Before the check-in: a deployment with no uploader credential has no platform backup, and
  // saying "ok" to the monitor would be a lie that reads as a healthy weekly backup forever. 501
  // rather than 503 -- this is "not configured to do this at all", not "temporarily unable".
  prepare: () => {
    const config = platformBackupConfigFromEnvironment();
    if (config) return config;
    log("cron_platform_backup.not_configured", "warn", {});
    return Response.json({ error: "not_configured" }, { status: 501 });
  },
  run: async (request, config) => {
    const db = await getDb();
    const now = nowDate();
    const runDate = backupRunDate(now);
    const startedAt = performance.now();
    // Event links inside trips.ics come from server configuration, never a
    // request header (src/lib/messages/notifications/app-url.ts).
    const origin = publicAppUrl() ?? new URL(request.url).origin;

    const shops = await listShopsForPlatformBackup(db);
    const outcomes: { shop: string; status: string; errorCode?: string }[] = [];
    let stored = 0;
    let failed = 0;
    let skipped = 0;

    for (const shop of shops) {
      if (performance.now() - startedAt >= SOFT_DEADLINE_MS) {
        skipped += 1;
        outcomes.push({ shop: shop.slug, status: "skipped" });
        continue;
      }
      const claimToken = crypto.randomUUID();
      const claimed = await claimPlatformBackupShop(db, {
        shopId: shop.id,
        token: claimToken,
        now: nowDate(),
      });
      if (!claimed) {
        skipped += 1;
        outcomes.push({ shop: shop.slug, status: "skipped" });
        continue;
      }
      if (performance.now() - startedAt >= SOFT_DEADLINE_MS) {
        await finishPlatformBackupShop(db, {
          shopId: shop.id,
          token: claimToken,
          succeeded: false,
          now: nowDate(),
        });
        skipped += 1;
        outcomes.push({ shop: shop.slug, status: "skipped" });
        continue;
      }
      const t = staffTranslator(toDiverLocale(shop.locale));
      let result: Awaited<ReturnType<typeof runPlatformBackup>>;
      try {
        result = await runPlatformBackup(db, {
          shopId: shop.id,
          config,
          origin,
          now,
          icsLabels: {
            calendarName: t("feed.shopTripsName", { shop: shop.slug }),
            crew: t("feed.crew"),
            course: t("feed.course"),
            day: (dayNumber) => t("feed.day", { number: dayNumber }),
          },
        });
      } catch (error) {
        await finishPlatformBackupShop(db, {
          shopId: shop.id,
          token: claimToken,
          succeeded: false,
          now: nowDate(),
        });
        throw error;
      }
      await finishPlatformBackupShop(db, {
        shopId: shop.id,
        token: claimToken,
        succeeded: result.status === "stored",
        now: nowDate(),
      });
      if (result.status === "stored") stored += 1;
      if (result.status === "failed") {
        failed += 1;
        await sentry.captureMessage("platform backup failed for a shop", {
          level: "error",
          tags: { backup_shop: shop.slug, backup_error: result.errorCode },
        });
        outcomes.push({ shop: shop.slug, status: result.status, errorCode: result.errorCode });
        continue;
      }
      outcomes.push({ shop: shop.slug, status: result.status });
    }

    // The run's census, filed beside its bundles so the AWS-side watchdog can tell a complete
    // invocation from a truncated one.
    const census = { shops: shops.length, stored, failed, skipped };
    const censusStored = await storePlatformBackupCensus({ config, census, now });
    if (!censusStored.ok) {
      log("cron_platform_backup.census_failed", "warn", { runDate, code: censusStored.errorCode });
    }

    // One line per run -- ids and codes only (LogContext's rule).
    log("cron_platform_backup.pass_complete", "info", {
      runDate,
      shops: shops.length,
      stored,
      failed,
      skipped,
      failedShops:
        outcomes
          .filter((outcome) => outcome.status === "failed")
          .map((outcome) => outcome.shop)
          .join(",") || undefined,
    });

    return { runDate, shops: shops.length, stored, failed, skipped, outcomes };
  },
  // A partial pass answers 500 so the scheduler's log agrees with Sentry that this run was not
  // clean.
  healthy: (summary) => summary.failed === 0 && summary.skipped === 0,
  unhealthyStatus: 500,
});
