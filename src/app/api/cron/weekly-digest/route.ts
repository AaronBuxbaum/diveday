import { getDb } from "@/db/client";
import { cronRoute } from "@/features/platform/cron-route";
import { sendDueWeeklyDigests } from "@/features/reports/weekly-digest";
import {
  WEEKLY_DIGEST_CRON_CRONTAB,
  weeklyDigestMayBeDueSomewhere,
} from "@/lib/reports/weekly-digest";
import { nowDate } from "@/lib/time/clock";

/** A Monday morning can fall due for many shops in one pass. */
export const maxDuration = 300;

/**
 * **The Monday email pass, hourly.** Its own monitor: a weekly promise on an hourly cadence, Sunday
 * to Tuesday UTC.
 */
export const GET = cronRoute({
  id: "weekly-digest",
  crontab: WEEKLY_DIGEST_CRON_CRONTAB,
  run: async () => {
    if (!weeklyDigestMayBeDueSomewhere(nowDate())) return { skipped: "no_shop_in_its_monday" };
    return sendDueWeeklyDigests(await getDb());
  },
});
