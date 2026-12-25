import { cacheLife } from "next/cache";
import { beforeEach, expect, it, vi } from "vitest";
import "@/test/harness";
import { reportCacheRead, shopRowsCacheGeneration } from "@/features/platform/runtime-cache";
import { diverTranslator } from "@/i18n/messages";
import { fileScopedShopContext } from "@/test/db";
import { drawn, elementsOf } from "@/test/server-tree";
import { MonthSightingsSection } from "./MonthSightingsShelf";

vi.mock("@/features/platform/runtime-cache", async (original) => {
  const real = await original<typeof import("@/features/platform/runtime-cache")>();
  return {
    ...real,
    reportCacheRead: vi.fn(),
    shopRowsCacheGeneration: vi.fn(real.shopRowsCacheGeneration),
  };
});

const ctx = fileScopedShopContext();

beforeEach(() => {
  for (const spy of [cacheLife, reportCacheRead, shopRowsCacheGeneration])
    vi.mocked(spy).mockClear();
});

const shelf = (sightingsEnabled: boolean) =>
  drawn(
    MonthSightingsSection({
      shop: { id: ctx.shop.id, sightingsEnabled },
      tz: ctx.shop.timezone,
      locale: "en-US",
      t: diverTranslator("en-US"),
    }),
  );

// Next refuses `cacheLife` outside a `"use cache"` body, so the call stands for the cache around it.
it("reads the month's sightings through an hourly cache that a changed shop row starts afresh", async () => {
  await shelf(true);
  expect(vi.mocked(cacheLife).mock.calls).toEqual([["hours"]]);
  expect(shopRowsCacheGeneration).toHaveBeenCalledOnce();
  expect(reportCacheRead).toHaveBeenCalledWith("month_sightings", expect.any(Number), {
    shopId: ctx.shop.id,
  });
});

it("reads nothing while the shop has sightings switched off", async () => {
  expect(elementsOf(await shelf(false), "section")).toEqual([]);
  expect(cacheLife).not.toHaveBeenCalled();
  expect(reportCacheRead).not.toHaveBeenCalled();
});
