import { getDb } from "@/db/client";
import { cronRoute } from "@/features/platform/cron-route";
import { collectPlatformSignals, recordPlatformSignals } from "@/features/platform/platform-health";
import { nowDate } from "@/lib/time/clock";

export const maxDuration = 60;

/** The weekly read behind `/platform`, minutes before the founder digest so one database wake serves both. */
export const GET = cronRoute({
  id: "platform-health",
  crontab: "4 11 * * 1",
  checkinMargin: 240,
  maxRuntime: 5,
  run: async () => {
    const now = nowDate();
    const collected = await collectPlatformSignals({ now });
    await recordPlatformSignals(await getDb(), collected, now);
    const readings = Object.values(collected);
    return {
      red: readings.filter((signal) => !signal.ok).length,
      unread: readings.filter((signal) => signal.reason === "unreadable").length,
      unconnected: readings.filter((signal) => signal.reason === "not_connected").length,
    };
  },
});
