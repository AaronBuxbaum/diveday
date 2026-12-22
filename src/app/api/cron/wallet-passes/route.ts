import { getDb } from "@/db/client";
import {
  configuredWalletPlatforms,
  pushChangedWalletPasses,
} from "@/features/boarding/wallet-pass";
import { cronRoute } from "@/features/platform/cron-route";

export const maxDuration = 60;

export const GET = cronRoute({
  id: "wallet-passes",
  crontab: "2 */3 * * *",
  checkinMargin: 10,
  // Sentry timeout grace only; the execution ceiling above remains sixty seconds.
  maxRuntime: 2,
  signals: {
    complete: null,
    failed: "cron_wallet_passes.scan_failed",
    sentryScan: "wallet_passes",
    unavailable: "wallet_unavailable",
  },
  prepare: () =>
    configuredWalletPlatforms().length > 0
      ? undefined
      : Response.json({ examined: 0, pushed: 0, failed: 0 }),
  run: async () => pushChangedWalletPasses(await getDb()),
  healthy: (summary) => summary.failed === 0,
  unhealthyStatus: 500,
});
