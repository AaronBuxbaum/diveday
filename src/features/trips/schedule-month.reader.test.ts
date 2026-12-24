import { describe, expect, it } from "vitest";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { getScheduleMonth } from "./schedule-month";

const ctx = fileScopedShopContext();
const HOUR = 3_600_000;
const NOW = new Date("2031-03-01T00:00:00Z");

describe("getScheduleMonth", () => {
  it("puts a departure on the shop's own day, with its seats, and leaves out a cancelled one", async () => {
    const { db } = ctx;
    const shop = await insertShop(db, {
      name: "Month Divers",
      slug: "month-divers",
      timezone: "America/New_York",
    });
    // 01:30 UTC on the 14th is 21:30 on the 13th in New York.
    const night = new Date("2031-03-14T01:30:00Z");
    const nightDive = await insertTrip(db, shop.id, {
      title: "Night dive",
      startsAt: night,
      endsAt: new Date(night.getTime() + 2 * HOUR),
      capacity: 8,
    });
    const _cancelled = await insertTrip(db, shop.id, {
      title: "Blown out",
      ...calledOffColumns(),
      startsAt: new Date("2031-03-20T13:00:00Z"),
      endsAt: new Date("2031-03-20T16:00:00Z"),
      capacity: 8,
    });
    const diver = await insertPerson(db, shop.id, { fullName: "Rua Keen" });
    await insertBooking(
      db,
      { shopId: shop.id, tripId: nightDive.id, personId: diver.id },
      { status: "booked" },
    );

    const { weeks, seats } = await getScheduleMonth(db, shop, {
      month: { year: 2031, month: 3 },
      now: NOW,
    });
    const days = weeks.flat().filter((day) => day.departures.length > 0);
    expect(days.map((day) => day.day)).toEqual(["2031-03-13"]);
    expect(days[0]?.departures.map((d) => [d.title, d.booked, d.capacity])).toEqual([
      ["Night dive", 1, 8],
    ]);
    expect(seats).toEqual({ booked: 1, capacity: 8 });
  });
});
