import { getDb } from "@/db/client";
import {
  DEMO_SCHEDULE_MIN_RUNWAY_DAYS,
  refreshCanonicalDemoSchedule,
} from "@/db/demo/demo-refresh";
import { cronRoute } from "@/features/platform/cron-route";

/** Most passes are one indexed aggregate and no write at all. */
export const maxDuration = 300;

/**
 * Keep the canonical demo shop's schedule from aging out from under its seed. See ADR
 * 20260812-demo-schedule-keeper. Fails closed exactly like the other scheduled routes:
 * `CRON_SECRET` must be configured and presented as a bearer token, or the endpoint answers 503
 * (unconfigured) / 401 (wrong or missing token) and writes nothing.
 */
export const GET = cronRoute({
  id: "demo-refresh",
  // 09:08 UTC is 4:08 to 5:08 AM in the demo shop's zone, before its day: the today pass moves a
  // boat onto `demoTodayDepartureStart(now)`, and run in the shop's evening that boat would sail at
  // 11:46 PM. The minute is the one after the usage pass, so the 09:xx dailies wake the database
  // once (`src/lib/time/cron-schedule.test.ts`).
  crontab: "8 9 * * *",
  checkinMargin: 240,
  maxRuntime: 10,
  run: async () => {
    const db = await getDb();
    const summary = await refreshCanonicalDemoSchedule(db);
    return { ...summary, minRunwayDays: DEMO_SCHEDULE_MIN_RUNWAY_DAYS };
  },
});
