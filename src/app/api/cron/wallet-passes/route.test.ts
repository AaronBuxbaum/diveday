// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/harness";

const mocks = vi.hoisted(() => ({
  platforms: vi.fn(),
  push: vi.fn(),
  checkIn: vi.fn(),
  capture: vi.fn(),
  flush: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/features/boarding/wallet-pass", () => ({
  configuredWalletPlatforms: mocks.platforms,
  pushChangedWalletPasses: mocks.push,
}));
vi.mock("@/features/platform/sentry-server", () => ({
  sentry: { captureCheckIn: mocks.checkIn, captureException: mocks.capture },
}));
vi.mock("@/lib/platform/log", () => ({ log: mocks.log }));
vi.mock("@/features/platform/log-shipping", () => ({ flushLogs: mocks.flush }));

import { GET, maxDuration } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "wallet-test-cron");
  mocks.platforms.mockReturnValue(["apple"]);
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  mocks.checkIn.mockResolvedValue("test-check-in");
  mocks.push.mockResolvedValue({ examined: 2, pushed: 1, failed: 0 });
});
afterEach(() => vi.unstubAllEnvs());
const request = (token = "wallet-test-cron") =>
  new Request("https://test.invalid/api/cron/wallet-passes", {
    headers: { Authorization: `Bearer ${token}` },
  });

describe("the native Wallet pass", () => {
  it("requires the cron credential before any read or Sentry check-in", async () => {
    expect((await GET(request("wrong"))).status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
    expect(mocks.checkIn).not.toHaveBeenCalled();
    expect(mocks.platforms).not.toHaveBeenCalled();
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request())).status).toBe(503);
  });
  it("does nothing while native platforms are dark", async () => {
    mocks.platforms.mockReturnValue([]);
    const response = await GET(request());
    expect(await response.json()).toEqual({ examined: 0, pushed: 0, failed: 0 });
    expect(getDb).not.toHaveBeenCalled();
    expect(mocks.checkIn).not.toHaveBeenCalled();
  });
  it("runs the bounded scan and completes its monitor", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mocks.push).toHaveBeenCalledWith(EMPTY_DB);
    expect(mocks.checkIn).toHaveBeenLastCalledWith({
      checkInId: "test-check-in",
      monitorSlug: "diveday-wallet-passes",
      status: "ok",
    });
    expect(mocks.flush).toHaveBeenCalledOnce();
  });
  it("monitors the deployed cadence beyond the unchanged execution deadline", async () => {
    await GET(request());
    expect(maxDuration).toBe(60);
    const [checkIn, config] = mocks.checkIn.mock.calls[0] ?? [];
    expect(checkIn).toEqual({ monitorSlug: "diveday-wallet-passes", status: "in_progress" });
    expect(config?.schedule).toEqual({ type: "crontab", value: "2 */3 * * *" });
    expect(config?.timezone).toBe("Etc/UTC");
    expect((config?.maxRuntime ?? 0) * 60).toBeGreaterThan(maxDuration);
  });
  it("marks a partial failed delivery as a failed run", async () => {
    mocks.push.mockResolvedValue({ examined: 2, pushed: 1, failed: 1 });
    expect((await GET(request())).status).toBe(500);
    expect(mocks.checkIn).toHaveBeenLastCalledWith({
      checkInId: "test-check-in",
      monitorSlug: "diveday-wallet-passes",
      status: "error",
    });
    expect(mocks.flush).toHaveBeenCalledOnce();
  });
  it("closes its monitor and returns a code without exposing a bootstrap error", async () => {
    const failure = new Error("private provider detail");
    vi.mocked(getDb).mockRejectedValueOnce(failure);
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "wallet_unavailable" });
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith("cron_wallet_passes.scan_failed", "error", {
      scan: "wallet-passes",
      errorName: "Error",
      errorCode: undefined,
    });
    // The real error reaches Sentry, tagged; only the response body stays coded.
    expect(mocks.capture).toHaveBeenCalledWith(failure, { tags: { cron_scan: "wallet_passes" } });
    expect(mocks.checkIn).toHaveBeenLastCalledWith({
      checkInId: "test-check-in",
      monitorSlug: "diveday-wallet-passes",
      status: "error",
    });
    expect(mocks.flush).toHaveBeenCalledOnce();
  });
});
