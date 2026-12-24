import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { executedDives, shops, tripsWithDeleted } from "@/db/schema";
import { LISTED_SHOP_SLUGS } from "@/db/seed/listed-shops";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { openPublicFunDives, pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { waterArea } from "@/features/public-site/water-areas";
import { fixtureMarineForecast } from "@/lib/sites/marine-forecast";
import { HOUR_MS as HOUR, nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { readWaterToday, type WaterReaders } from "./store";

const ctx = fileScopedShopContext();

const KEY_LARGO = waterArea("key-largo");
const DESTIN = waterArea("destin");
if (!KEY_LARGO || !DESTIN) throw new Error("areas missing");

const readers: WaterReaders = {
  forecast: async (_area, at) => fixtureMarineForecast(at),
  tides: async () => null,
};

const read = (area = KEY_LARGO) => readWaterToday(ctx.db, { area, now: nowDate(), readers });

async function listedShop(slug: string) {
  const shop = await getShopBySlug(ctx.db, slug);
  if (!shop) throw new Error(`${slug} missing`);
  return shop;
}

/** A dive one of the shop's crews logged yesterday morning. */
async function loggedYesterday(shopId: string, visibility: string) {
  const endsAt = new Date(nowMs() - 24 * HOUR);
  const [trip] = await ctx.db
    .insert(tripsWithDeleted)
    .values({
      shopId,
      title: `Yesterday ${visibility}`,
      startsAt: new Date(endsAt.getTime() - 4 * HOUR),
      endsAt,
      capacity: 12,
      plannedDives: 1,
      priceCents: 13000,
    })
    .returning({ id: tripsWithDeleted.id });
  if (!trip) throw new Error("trip insert returned no row");
  await ctx.db.insert(executedDives).values({
    shopId,
    tripId: trip.id,
    diveNumber: 1,
    exitedAt: new Date(endsAt.getTime() - HOUR),
    observedConditions: { visibility, current: "Light" },
  });
}

describe("readWaterToday", () => {
  it("draws an area with no shops from public numbers alone", async () => {
    const page = await read(DESTIN);
    expect(page.forecast?.waterTemperatureC).toBe(25);
    expect(page.reports).toEqual([]);
    expect(page.boats.list).toEqual([]);
  });

  it("lists the listed shops' boats with space, tomorrow when today has none", async () => {
    const page = await read();
    expect(page.boats.day).toBe("tomorrow");
    expect(new Set(page.boats.list.map((boat) => boat.shopSlug))).toEqual(
      new Set(LISTED_SHOP_SLUGS),
    );
    for (const boat of page.boats.list) expect(boat.seatsLeft).toBeGreaterThan(0);
  });

  it("never shows the demo shop beside real ones", async () => {
    const page = await read();
    expect(page.boats.list.map((boat) => boat.shopSlug)).not.toContain(ctx.shop.slug);
  });

  it("shows yesterday's crew records only from a shop whose Morning Report is on", async () => {
    const [on, off] = await Promise.all(LISTED_SHOP_SLUGS.map(listedShop));
    await ctx.db.update(shops).set({ morningReportEnabled: false }).where(eq(shops.id, off.id));
    await loggedYesterday(on.id, "Published vis");
    await loggedYesterday(off.id, "Unpublished vis");
    const page = await read();
    const seen = page.reports.map((report) => report.visibility);
    expect(seen).toContain("Published vis");
    expect(seen).not.toContain("Unpublished vis");
    expect(new Set(page.reports.map((report) => report.shopSlug))).toEqual(new Set([on.slug]));
  });

  it("shows nothing of a shop that said no to search", async () => {
    const shop = await listedShop(LISTED_SHOP_SLUGS[0]);
    await ctx.db
      .update(shops)
      .set({ morningReportEnabled: true, searchListingOptOutAt: nowDate() })
      .where(eq(shops.id, shop.id));
    await loggedYesterday(shop.id, "Opted-out vis");
    const page = await read();
    expect(page.reports).toEqual([]);
    expect(page.boats.list.map((boat) => boat.shopSlug)).not.toContain(shop.slug);
    expect(page.boats.list.length).toBeGreaterThan(0);
  });

  it("offers each shop's soonest open boats, as the shop's own schedule reads them", async () => {
    const [first, second] = await Promise.all(LISTED_SHOP_SLUGS.map(listedShop));
    const window = { from: nowDate(), to: new Date(nowMs() + 10 * 24 * HOUR) };
    const shopIds = [second.id, ctx.shop.id, first.id];
    const open = await openPublicFunDives(ctx.db, shopIds, window);
    for (const shopId of shopIds) {
      const { trips } = await pagedUpcomingTripsWithCounts(ctx.db, shopId, {
        limit: 100,
        hasSpace: true,
        publicOnly: true,
        tripType: "fun_dive",
        notHeld: true,
        from: window.from,
        monthEnd: window.to,
        now: window.from,
      });
      expect(trips.length).toBeGreaterThan(0);
      expect(open.filter((trip) => trip.shopId === shopId)).toEqual(
        trips.map((trip) => ({
          id: trip.id,
          shopId,
          title: trip.title,
          startsAt: trip.startsAt,
          seatsLeft: Math.max(0, trip.sellableCapacity - trip.booked),
        })),
      );
    }
    expect(await openPublicFunDives(ctx.db, [], window)).toEqual([]);
  });

  it("never offers a private boat", async () => {
    const shop = await listedShop(LISTED_SHOP_SLUGS[0]);
    const startsAt = new Date(nowMs() + 30 * HOUR);
    const boat = (title: string, isPrivate: boolean) => ({
      shopId: shop.id,
      title,
      isPrivate,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR),
      capacity: 12,
      plannedDives: 1,
      priceCents: 13000,
    });
    await ctx.db
      .insert(tripsWithDeleted)
      .values([boat("Open reef boat", false), boat("Chartered reef boat", true)]);
    const window = { from: nowDate(), to: new Date(nowMs() + 48 * HOUR) };
    const titles = (await openPublicFunDives(ctx.db, [shop.id], window)).map((trip) => trip.title);
    expect(titles).toContain("Open reef boat");
    expect(titles).not.toContain("Chartered reef boat");
  });
});
