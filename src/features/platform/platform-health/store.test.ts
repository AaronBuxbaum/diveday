import { beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { cronRoute } from "@/features/platform/cron-route";
import { NOT_CONNECTED, PLATFORM_SIGNALS, type SignalReading } from "./rules";
import { listPlatformSignals, noteCronOk, recordPlatformSignals } from "./store";
import "@/test/fake-sentry";
import "@/test/harness";
import { fileScopedShopContext } from "@/test/db";

const NOW = new Date("2026-12-21T10:37:00Z");
const ctx = fileScopedShopContext();

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  vi.stubEnv("CRON_SECRET", "a-cron-secret");
});

function readings(reading: SignalReading): Parameters<typeof recordPlatformSignals>[1] {
  return {
    cloudwatch_alarms: reading,
    critical_advisories: reading,
    infra_drift: reading,
    last_dump: reading,
    pending_approvals: reading,
    restore_drill: reading,
    scheduled_workflows: reading,
    sentry_issues: reading,
  };
}

async function pass(healthy: boolean, run = async () => ({})) {
  const GET = cronRoute({
    id: "founder-metrics",
    crontab: "7 11 * * *",
    healthy: () => healthy,
    run,
  });
  return GET(
    new Request("http://localhost/api/cron/founder-metrics", {
      headers: { authorization: "Bearer a-cron-secret" },
    }),
  );
}
const recorded = async () => (await listPlatformSignals(ctx.db)).map((signal) => signal.id);

it("keeps one row per signal, the newest reading", async () => {
  await recordPlatformSignals(ctx.db, readings(NOT_CONNECTED), new Date("2026-12-14T10:37:00Z"));
  await recordPlatformSignals(
    ctx.db,
    readings({ ok: true, asOf: NOW, count: 0, reason: null }),
    NOW,
  );
  const stored = await listPlatformSignals(ctx.db);
  expect(stored).toHaveLength(PLATFORM_SIGNALS.length);
  expect(stored[0]).toMatchObject({ ok: true, asOf: NOW, count: 0, reason: null, checkedAt: NOW });
});

it("records a scheduled pass that worked, and none that failed", async () => {
  await pass(false);
  await pass(true, async () => {
    throw new Error("the pass broke");
  });
  expect(await recorded()).toEqual([]);
  await pass(true);
  expect(await recorded()).toEqual(["cron:founder-metrics"]);
});

it("never fails a pass whose receipt could not be written", async () => {
  vi.mocked(getDb).mockRejectedValue(new Error("database gone"));
  await expect(noteCronOk("founder-metrics", NOW)).resolves.toBeUndefined();
  expect((await pass(true)).status).toBe(200);
});
