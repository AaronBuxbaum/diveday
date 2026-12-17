import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";

const mocks = vi.hoisted(() => ({ read: vi.fn(), shop: vi.fn() }));
vi.mock("@/db/shop-setup/shops", () => ({ shopByIdCached: mocks.shop }));
vi.mock("@/db/sites/dive-sites", () => ({ getGlobalDiveSiteTemplate: mocks.read }));
vi.mock("@/i18n/request", () => ({ requestLocale: async () => "en-US" }));

import { catalogPinDetailsAction } from "./catalog-pin-actions";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue("db" as never);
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
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith("db", "reef");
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
