// source-read-ok: there when the rule was set
import { describe, expect, it } from "vitest";
import { routeSource } from "@/test/route-source";

describe("the public pages with sightings switched off", () => {
  it("reads the month's sightings through an hourly cache keyed on the shop's month", () => {
    const shelf = routeSource(import.meta.dirname, "_components/MonthSightingsShelf.tsx");
    expect(shelf).toContain('"use cache";\n  cacheLife("hours");');
    expect(shelf).toContain("return { sightings, computedAtMs: cacheStamp() };");
    expect(shelf).toContain(
      "publicMonthSightings(shopId, tz, shopMonth, shopRowsCacheGeneration())",
    );
    expect(shelf).toContain('reportCacheRead("month_sightings", cached.computedAtMs, { shopId });');
  });
});
