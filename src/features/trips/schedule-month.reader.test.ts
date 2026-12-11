import { describe, expect, it } from "vitest";
import { bookings, peopleWithRemoved, shops, tripsWithDeleted } from "@/db/schema";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { getScheduleMonth } from "./schedule-month";

const ctx = fileScopedShopContext();
const HOUR = 3_600_000;
const NOW = new Date("2031-03-01T00:00:00Z");

describe("getScheduleMonth", () => {
  it("puts a departure on the shop's own day, with its seats, and leaves out a cancelled one", async () => {
    const { db } = ctx;
    const [shop] = await db
      .insert(shops)
      .values({ name: "Month Divers", slug: "month-divers", timezone: "America/New_York" })
      .returning();
    if (!shop) throw new Error("shop");
    // 01:30 UTC on the 14th is 21:30 on the 13th in New York.
    const night = new Date("2031-03-14T01:30:00Z");
    const [nightDive, cancelled] = await db
      .insert(tripsWithDeleted)
      .values([
        {
          shopId: shop.id,
          title: "Night dive",
          startsAt: night,
          endsAt: new Date(night.getTime() + 2 * HOUR),
          capacity: 8,
        },
        {
          shopId: shop.id,
          title: "Blown out",
          ...calledOffColumns(),
          startsAt: new Date("2031-03-20T13:00:00Z"),
          endsAt: new Date("2031-03-20T16:00:00Z"),
          capacity: 8,
        },
      ])
      .returning();
    if (!nightDive || !cancelled) throw new Error("trips");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Rua Keen" })
      .returning();
    if (!diver) throw new Error("diver");
    await db.insert(bookings).values({
      shopId: shop.id,
      tripId: nightDive.id,
      personId: diver.id,
      bookedAs: "diver",
      status: "booked",
    });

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
