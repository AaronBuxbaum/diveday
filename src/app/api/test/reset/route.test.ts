import type { SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import { callArgs } from "@/test/mock-calls";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import "@/test/harness";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/demo/demo-reset-snapshot", () => ({
  purgeMintedDemoShopsWithoutTriggers: vi.fn(),
  resetDemoFromSnapshot: vi.fn(),
}));
vi.mock("@/db/shop-setup/shops", () => ({ getShopBySlug: vi.fn() }));

import { getShopBySlug } from "@/db/shop-setup/shops";
import {
  purgeMintedDemoShopsWithoutTriggers,
  resetDemoFromSnapshot,
} from "@/features/demo/demo-reset-snapshot";
import { moveServerClock } from "@/features/platform/test-clock";
import { POST } from "./route";

// `execute` is what the route reclaims dead tuples through; a bare object would make that call
// throw into the route's own catch and the assertion below would pass for the wrong reason.
const FAKE_DB = Object.assign({}, SENTINEL_DB, {
  execute: vi.fn<(query: SQL) => Promise<void>>(),
});
const secret = "e2e-test-secret";

/** The statement the route reclaimed dead tuples with. */
function vacuumed(): string {
  const [query] = callArgs(FAKE_DB.execute);
  return new PgDialect().sqlToQuery(query).sql;
}

function resetRequest(authorization?: string) {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.authorization = authorization;
  return new Request("http://localhost/api/test/reset", { method: "POST", headers });
}

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("DIVEDAY_E2E_SECRET", secret);
  FAKE_DB.execute.mockReset().mockResolvedValue();
  vi.mocked(getDb).mockResolvedValue(FAKE_DB);
  vi.mocked(getShopBySlug)
    .mockReset()
    .mockResolvedValue(aShop({ id: "shop_1", isDemo: true }));
  vi.mocked(resetDemoFromSnapshot)
    .mockReset()
    .mockResolvedValue({ mode: "snapshot", wrote: ["bookings", "trips"] });
  vi.mocked(purgeMintedDemoShopsWithoutTriggers)
    .mockReset()
    .mockResolvedValue({ shops: 0, deletedFrom: [] });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/test/reset — auth gate (specialist-optimization-audit-20260731.md §5)", () => {
  it("404s with a missing Authorization header, even with DIVEDAY_E2E=1 in a production-shaped runtime", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DIVEDAY_E2E", "1");
    const response = await POST(resetRequest());
    expect(response.status).toBe(404);
    expect(resetDemoFromSnapshot).not.toHaveBeenCalled();
  });

  it("404s with the wrong bearer token", async () => {
    const response = await POST(resetRequest("Bearer wrong-secret"));
    expect(response.status).toBe(404);
    expect(resetDemoFromSnapshot).not.toHaveBeenCalled();
  });

  it("404s when DIVEDAY_E2E_SECRET isn't configured at all, regardless of the header sent", async () => {
    vi.stubEnv("DIVEDAY_E2E_SECRET", "");
    const response = await POST(resetRequest(`Bearer ${secret}`));
    expect(response.status).toBe(404);
    expect(resetDemoFromSnapshot).not.toHaveBeenCalled();
  });

  it("404s whenever a real database is configured, even with the correct secret", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example");
    const response = await POST(resetRequest(`Bearer ${secret}`));
    expect(response.status).toBe(404);
    expect(resetDemoFromSnapshot).not.toHaveBeenCalled();
  });

  it("succeeds with the correct bearer token", async () => {
    const response = await POST(resetRequest(`Bearer ${secret}`));
    expect(response.status).toBe(200);
    expect(resetDemoFromSnapshot).toHaveBeenCalledWith(FAKE_DB, "shop_1");
    expect(purgeMintedDemoShopsWithoutTriggers).toHaveBeenCalledWith(FAKE_DB);
    // And reclaims what it just deleted — see the route's own comment for why
    // a run of this endpoint that skips it degrades a whole local e2e suite.
    expect(FAKE_DB.execute).toHaveBeenCalledTimes(1);
    // And says how it was served and what it cost, so a slow reset can be read
    // off a request log rather than inferred from a test's budget.
    expect(await response.json()).toMatchObject({ ok: true, mode: "snapshot" });
    expect(response.headers.get("Server-Timing")).toMatch(
      /^reset;dur=[\d.]+;desc="snapshot", purge;dur=[\d.]+, vacuum;dur=[\d.]+, total;dur=[\d.]+$/,
    );
  });

  it("puts the clock back where the server booted, ahead of the rows", async () => {
    vi.stubEnv("DIVEDAY_CLOCK", "2026-07-21T13:30:00.000Z");
    moveServerClock(new Date("2026-07-21T23:00:00.000Z"));
    expect(process.env.DIVEDAY_CLOCK).toBe("2026-07-21T23:00:00.000Z");
    await POST(resetRequest(`Bearer ${secret}`));
    expect(process.env.DIVEDAY_CLOCK).toBe("2026-07-21T13:30:00.000Z");
    expect(process.env.DIVEDAY_CLOCK_BOOT).toBeUndefined();
  });

  it("vacuums and analyzes only the tables a replay wrote", async () => {
    await POST(resetRequest(`Bearer ${secret}`));
    expect(vacuumed()).toBe('vacuum (analyze) public."bookings", public."trips"');
  });

  it("adds the tables a purge of minted shops deleted from", async () => {
    vi.mocked(resetDemoFromSnapshot).mockResolvedValue({ mode: "snapshot", wrote: ["trips"] });
    vi.mocked(purgeMintedDemoShopsWithoutTriggers).mockResolvedValue({
      shops: 1,
      deletedFrom: ["people", "trips"],
    });
    await POST(resetRequest(`Bearer ${secret}`));
    expect(vacuumed()).toBe('vacuum (analyze) public."people", public."trips"');
  });

  it("vacuums and analyzes everything after a real reset or a purge that cannot name its tables", async () => {
    vi.mocked(resetDemoFromSnapshot).mockResolvedValue({ mode: "captured", wrote: null });
    await POST(resetRequest(`Bearer ${secret}`));
    expect(vacuumed()).toBe("vacuum (analyze)");

    FAKE_DB.execute.mockClear();
    vi.mocked(resetDemoFromSnapshot).mockResolvedValue({ mode: "snapshot", wrote: ["trips"] });
    vi.mocked(purgeMintedDemoShopsWithoutTriggers).mockResolvedValue({
      shops: 2,
      deletedFrom: null,
    });
    await POST(resetRequest(`Bearer ${secret}`));
    expect(vacuumed()).toBe("vacuum (analyze)");
  });

  it("leaves a shop that is not a demo alone", async () => {
    vi.mocked(getShopBySlug).mockResolvedValue(aShop({ id: "shop_1", isDemo: false }));
    const response = await POST(resetRequest(`Bearer ${secret}`));
    expect(response.status).toBe(200);
    expect(resetDemoFromSnapshot).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ mode: "skipped" });
  });

  it("still resets when the runtime refuses the reclaim", async () => {
    // A reset whose fixture is already restored must not fail over
    // housekeeping — the only cost of a skipped reclaim is slow growth.
    FAKE_DB.execute.mockRejectedValue(new Error("VACUUM cannot run inside a transaction block"));
    const response = await POST(resetRequest(`Bearer ${secret}`));
    expect(response.status).toBe(200);
    expect(resetDemoFromSnapshot).toHaveBeenCalled();
  });
});
