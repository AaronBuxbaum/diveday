import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { SENTINEL_DB } from "@/test/sentinel-db";

const mocks = vi.hoisted(() => ({ read: vi.fn(), shop: vi.fn() }));
vi.mock("@/db/shop-setup/shops", () => ({ shopByIdCached: mocks.shop }));
vi.mock("@/db/sites/dive-site-templates", () => ({ getGlobalDiveSiteTemplate: mocks.read }));

import { catalogPinDetailsAction } from "./catalog-pin-actions";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  vi.clearAllMocks();
  signInAtFakeGate("captain", { personId: "p", shop: { id: "s", slug: "demo" } });
  mocks.shop.mockResolvedValue({ id: "s", defaultLocale: "en-US", depthUnit: "m" });
  mocks.read.mockResolvedValue({
    version: { briefing: { description: "A".repeat(500), difficultyLevel: "beginner" } },
  });
});

describe("catalog detail action", () => {
  it("gates the shop live before the current published template read", async () => {
    const result = await catalogPinDetailsAction("reef");
    expect(requireStaffSession).toHaveBeenCalledOnce();
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith(SENTINEL_DB, "reef");
    expect(result?.description).toHaveLength(360);
    expect(Object.keys(result ?? {})).toEqual(["details", "description"]);
  });

  it("never reads the catalog on a demoted session refusal", async () => {
    signInAtFakeGate("diver", { personId: "p", shop: { id: "s", slug: "demo" } });
    expect(await redirectedTo(() => catalogPinDetailsAction("reef"))).toBe("/sign-in");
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
