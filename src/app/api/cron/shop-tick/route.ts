import { getDb } from "@/db/client";
import { requireCronSecret } from "@/features/platform/cron-auth";
import { cronRoute } from "@/features/platform/cron-route";
import { flushLogs } from "@/features/platform/log-shipping";
import {
  isShopTickScan,
  runShopTick,
  SHOP_TICK_SCANS,
  shopTickIsHealthy,
} from "@/features/platform/shop-tick";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { SHOP_TICK_CRONTAB } from "@/lib/time/cron-schedule";

/** A whole boat's reminders or recaps can come due at once; keep the provider-bound pass bounded. */
export const maxDuration = 300;

/**
 * **Every shop cadence, hourly**: one route, one monitor, the scans in
 * `src/features/platform/shop-tick`.
 */
const tick = cronRoute({
  id: "shop-tick",
  crontab: SHOP_TICK_CRONTAB,
  run: async () => runShopTick(await getDb(), nowDate(), SHOP_TICK_SCANS),
  healthy: shopTickIsHealthy,
});

/** `?scan=<name>` (repeatable) reruns only those scans, by hand or from an end-to-end test. */
export async function GET(request: Request): Promise<Response> {
  const named = new URL(request.url).searchParams.getAll("scan");
  if (named.length === 0) return tick(request);

  const refusal = requireCronSecret(request);
  if (refusal) return refusal;
  const unknown = named.filter((scan) => !isShopTickScan(scan));
  if (unknown.length > 0) return Response.json({ error: "unknown_scan", unknown }, { status: 400 });
  try {
    const scans = [...new Set(named.filter(isShopTickScan))];
    const summary = await runShopTick(await getDb(), nowDate(), scans);
    log("cron_shop_tick.rerun_complete", "info", { scans: scans.join(",") });
    return Response.json(summary);
  } finally {
    await flushLogs();
  }
}
