import { describe, expect, it } from "vitest";
import { tripScheduleDays } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { onShopTrip } from "./trip-of-shop";

const ctx = fileScopedShopContext();

describe("onShopTrip", () => {
  it("matches a trip's rows only for the shop that owns the trip", async () => {
    const { db } = ctx;
    const mine = await otherShop(db);
    const theirs = await otherShop(db);
    const day = { dayNumber: 1, startsAt: mine.trip.startsAt, endsAt: mine.trip.endsAt };
    await db.insert(tripScheduleDays).values({ tripId: mine.trip.id, ...day });
    const read = (shopId: string, tripId: string) =>
      db
        .select({ tripId: tripScheduleDays.tripId })
        .from(tripScheduleDays)
        .where(onShopTrip(tripScheduleDays.tripId, { shopId, tripId }));
    expect(await read(mine.shop.id, mine.trip.id)).toEqual([{ tripId: mine.trip.id }]);
    expect(await read(theirs.shop.id, mine.trip.id)).toEqual([]);
    expect(await read(mine.shop.id, theirs.trip.id)).toEqual([]);
  });
});
