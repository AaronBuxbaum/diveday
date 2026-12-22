// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { signInAtFakeGate, signOutAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { GET } from "./route";

/** **`/shop` is where the installed app opens** (`start_url` in src/app/manifest.ts). */

vi.mock("@/db/shop-setup/shops", () => ({ getShopById: vi.fn() }));

const signInStaffer = () =>
  signInAtFakeGate("captain", { personId: "person-1", shop: { id: "shop-1", slug: "stale-slug" } });

const open = () => GET(new Request("https://dive.day/shop"), { params: Promise.resolve({}) });

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  vi.mocked(getShopById).mockReset();
});

describe("GET /shop", () => {
  it("sends a staffer to their own shop, by the shop row's slug", async () => {
    signInStaffer();
    vi.mocked(getShopById).mockResolvedValue(aShop({ slug: "reef-life" }));

    const response = await open();

    // Temporary: where `/shop` leads depends on who is asking.
    expect(response.status).toBe(307);
    // Relative, so the hop keeps the host the cookie was set on.
    expect(response.headers.get("Location")).toBe("/shop/reef-life");
    // Per person: no shared cache may hand one staffer's shop to the next.
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    // The session's shop, never a slug the cookie carried.
    expect(getShopById).toHaveBeenCalledWith({}, "shop-1");
  });

  it("escapes the slug it builds the Location from", async () => {
    signInStaffer();
    vi.mocked(getShopById).mockResolvedValue(aShop({ slug: "a?b#c" }));

    const response = await open();

    expect(response.headers.get("Location")).toBe("/shop/a%3Fb%23c");
  });

  it("leaves anyone who is not live staff to the session gate's own refusal", async () => {
    signOutAtFakeGate();

    expect(await redirectedTo(open)).toBe("/sign-in");
    expect(getShopById).not.toHaveBeenCalled();
  });

  it("answers not found when the session's shop row is gone", async () => {
    signInStaffer();
    vi.mocked(getShopById).mockResolvedValue(null);

    expect((await open()).status).toBe(404);
  });
});
