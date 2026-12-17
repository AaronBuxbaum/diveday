import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/harness";
import { getDb } from "@/db/client";

const mocks = vi.hoisted(() => ({ gate: vi.fn(), read: vi.fn(), shop: vi.fn() }));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: mocks.gate }));
vi.mock("@/db/shop-setup/shops", () => ({ shopByIdCached: mocks.shop }));
vi.mock("@/db/sites/dive-sites", () => ({ getGlobalDiveSiteTemplate: mocks.read }));
vi.mock("@/i18n/request", () => ({ requestLocale: async () => "en-US" }));

import { catalogPinDetailsAction } from "./catalog-pin-actions";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue("db" as never);
  vi.clearAllMocks();
  mocks.gate.mockResolvedValue({ user: { shopId: "s", personId: "p", shopSlug: "demo" } });
  mocks.shop.mockResolvedValue({ id: "s", defaultLocale: "en-US", depthUnit: "m" });
  mocks.read.mockResolvedValue({
    version: { briefing: { description: "A".repeat(500), difficultyLevel: "beginner" } },
  });
});

describe("catalog detail action", () => {
  it("gates the shop live before the current published template read", async () => {
    const result = await catalogPinDetailsAction("reef");
    expect(mocks.gate).toHaveBeenCalledOnce();
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith("db", "reef");
    expect(result?.description).toHaveLength(360);
    expect(Object.keys(result ?? {})).toEqual(["details", "description"]);
  });

  it("never reads the catalog on a demoted session refusal", async () => {
    mocks.gate.mockRejectedValueOnce(new Error("not found"));
    await expect(catalogPinDetailsAction("reef")).rejects.toThrow("not found");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("returns nothing for a missing published template or invalid slug", async () => {
    mocks.read.mockResolvedValueOnce(null);
    expect(await catalogPinDetailsAction("missing")).toBeNull();
    mocks.read.mockClear();
    expect(await catalogPinDetailsAction("a".repeat(201))).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
  });
});
