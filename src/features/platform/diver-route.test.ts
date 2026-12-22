// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import "@/test/harness";
import { SENTINEL_DB as DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { type DiverRouteContext, diverRoute } from "./diver-route";

vi.mock("@/features/platform/shops-cached", () => ({ shopBySlugCached: vi.fn() }));
vi.mock("@/features/accounts/diver-sign-in", () => ({ currentDiver: vi.fn() }));

import { currentDiver } from "@/features/accounts/diver-sign-in";
import { shopBySlugCached } from "@/features/platform/shops-cached";

const DIVER = { capabilityId: "capability-1", shopId: "shop-1", personId: "person-1" };
const run = vi.fn(async ({ land }: DiverRouteContext<{ shopSlug: string }>) =>
  land("/s/reef-life/me"),
);
const GET = diverRoute({ run });
const open = () =>
  GET(new Request("https://dive.day/s/reef-life/me/x"), {
    params: Promise.resolve({ shopSlug: "reef-life" }),
  });

beforeEach(() => {
  run.mockClear();
  vi.mocked(getDb).mockResolvedValue(DB);
  vi.mocked(shopBySlugCached)
    .mockReset()
    .mockResolvedValue(aShop({ id: "shop-1", slug: "reef-life" }));
  vi.mocked(currentDiver).mockReset().mockResolvedValue(DIVER);
});

describe("diverRoute", () => {
  it("hands run the shop the URL names and the diver signed in there", async () => {
    const response = await open();

    expect(currentDiver).toHaveBeenCalledWith(DB, "shop-1");
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { shopSlug: "reef-life" },
        db: DB,
        shop: expect.objectContaining({ id: "shop-1" }),
        diver: DIVER,
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://dive.day/s/reef-life/me");
  });

  it("sends a visitor with no session at this shop to its sign-in, and runs nothing", async () => {
    vi.mocked(currentDiver).mockResolvedValue(null);
    const response = await open();

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://dive.day/s/reef-life/sign-in");
    expect(run).not.toHaveBeenCalled();
  });

  it("is a 404 for a slug that is no shop, before any session is read", async () => {
    vi.mocked(shopBySlugCached).mockResolvedValue(null);

    expect((await open()).status).toBe(404);
    expect(currentDiver).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});
