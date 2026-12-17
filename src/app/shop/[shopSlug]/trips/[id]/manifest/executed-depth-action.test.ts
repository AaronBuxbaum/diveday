import { beforeEach, describe, expect, it, vi } from "vitest";
import { upsertExecutedDive } from "@/db/after-the-dive/executed-dives";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { staffSession } from "@/test/staff-session";
import { saveExecutedDiveAction } from "./actions";
import "@/test/harness";
import { getDb } from "@/db/client";

vi.mock("@/db/shop-setup/shops", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/shop-setup/shops")>()),
  getShopById: vi.fn(),
}));
vi.mock("@/db/after-the-dive/executed-dives", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/after-the-dive/executed-dives")>()),
  upsertExecutedDive: vi.fn(async () => ({ ok: true }) as const),
}));
vi.mock("@/features/accounts/session", async () =>
  (await import("@/test/staff-session")).sessionMockOverStaffSession(),
);
const SHOP = { id: "00000000-0000-4000-8000-000000000001", slug: "blue-mantis" };
const ctx = {
  shopSlug: SHOP.slug,
  tripId: "00000000-0000-4000-8000-0000000000aa",
  checkpoint: "after_dive_1",
} as const;
function form(value: string, unit?: string) {
  const data = new FormData();
  data.set("diveNumber", "1");
  data.set("actualSiteId", "");
  data.set("maxDepthMeters", value);
  if (unit !== undefined) data.set("depthUnit", unit);
  return data;
}
beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue({} as never);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({
      shopId: SHOP.id,
      shopSlug: SHOP.slug,
      personId: "00000000-0000-4000-8000-000000000002",
    }),
  );
  vi.mocked(getShopById).mockResolvedValue({
    ...SHOP,
    timezone: "UTC",
    depthUnit: "meters",
  } as Awaited<ReturnType<typeof getShopById>>);
  vi.mocked(upsertExecutedDive).mockClear();
});
describe("executed depth uses the submitted measurement unit", () => {
  it.each([
    ["feet", "meters", "60", 18.288],
    ["meters", "feet", "20.4", 20.4],
    ["feet", "feet", "60.5", 18.4404],
    ["meters", "meters", "20.4", 20.4],
  ] as const)(
    "keeps a %s form correct after preferences become %s",
    async (authored, current, value, meters) => {
      vi.mocked(getShopById).mockResolvedValue({
        ...SHOP,
        timezone: "UTC",
        depthUnit: current,
      } as Awaited<ReturnType<typeof getShopById>>);
      expect(await saveExecutedDiveAction(ctx, undefined, form(value, authored))).toEqual({
        status: "ok",
      });
      expect(upsertExecutedDive).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ maxDepthMeters: meters, shopId: SHOP.id, tripId: ctx.tripId }),
      );
    },
  );
  it.each([undefined, "yards"])("rejects absent or invalid units (%s)", async (unit) => {
    expect(await saveExecutedDiveAction(ctx, undefined, form("60", unit))).toEqual({
      status: "error",
      reason: "invalid",
    });
    expect(upsertExecutedDive).not.toHaveBeenCalled();
  });
  it.each([
    ["301", "meters"],
    ["1000", "feet"],
  ] as const)("checks the canonical bound for %s %s", async (value, unit) => {
    expect(await saveExecutedDiveAction(ctx, undefined, form(value, unit))).toEqual({
      status: "error",
      reason: "depth_out_of_range",
    });
    expect(upsertExecutedDive).not.toHaveBeenCalled();
  });
  it.each(["blank", "not-recorded", "spaces"])("writes null for %s depth", async (kind) => {
    const data = form(kind === "blank" ? "" : kind === "spaces" ? "   " : "60", "feet");
    if (kind === "not-recorded") data.set("notRecorded", "depth");
    expect(await saveExecutedDiveAction(ctx, undefined, data)).toEqual({ status: "ok" });
    expect(upsertExecutedDive).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ maxDepthMeters: null }),
    );
  });
});
