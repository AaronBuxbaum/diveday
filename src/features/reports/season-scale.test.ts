// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, peopleWithRemoved, shops, tripsWithDeleted } from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { seasonStartInstant } from "@/lib/reports/season";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { seasonScale } from "./season-scale";

const ctx = fileScopedShopContext();

/**
 * **The season's scale** — ADR 20260904-reef-all-the-way-down, Budget rule 3.
 *
 * Every case here is about what the count must *not* include, because a fact
 * of scale that is wrong is worse than one that never renders: the shop reads
 * "your 400th diver" and knows it is not.
 */
const ZONE = "America/New_York";
// 09:30 in New York, so the shop day runs 04:00Z to 04:00Z the next day.
const NOW = new Date("2026-07-21T13:30:00.000Z");
const SEASON = seasonStartInstant(NOW, ZONE, { month: 1, day: 1 });

async function freshShop(slug: string) {
  const db = ctx.db;
  const [shop] = await db
    .insert(shops)
    .values({ name: `Shop ${slug}`, slug, timezone: ZONE })
    .returning();
  if (!shop) throw new Error("test shop insert failed");
  return { db, shopId: shop.id };
}

async function aDeparture(db: AppDb, shopId: string, startsAt: Date) {
  const trip = await createTrip(db, {
    shopId,
    title: "Two-Tank Reef",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip insert failed");
  return trip;
}

async function aSeat(
  db: AppDb,
  shopId: string,
  tripId: string,
  fullName: string,
  status: "booked" | "cancelled" | "no_show" = "booked",
) {
  const [person] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!person) throw new Error("test person insert failed");
  const [booking] = await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId, tripId, personId: person.id, status })
    .returning();
  if (!booking) throw new Error("test booking insert failed");
  return booking;
}

const scale = (db: AppDb, shopId: string) => seasonScale(db, shopId, ZONE, SEASON, NOW);

describe("seasonScale", () => {
  it("counts nothing for a shop with no departures", async () => {
    const { db, shopId } = await freshShop("season-empty");
    expect(await scale(db, shopId)).toEqual({
      diversBefore: 0,
      todaySeats: [],
      firstBoatOfSeason: false,
    });
  });

  it("counts this season's earlier divers and leaves today's out of them", async () => {
    const { db, shopId } = await freshShop("season-before");
    const earlier = await aDeparture(db, shopId, new Date("2026-06-10T14:00:00.000Z"));
    await aSeat(db, shopId, earlier.id, "Ada Lindqvist");
    // Checked in: a held seat with the trail's arrival.
    const hugo = await aSeat(db, shopId, earlier.id, "Hugo Marsh");
    await markArrived(db, hugo.id);
    const today = await aDeparture(db, shopId, new Date("2026-07-21T15:00:00.000Z"));
    await aSeat(db, shopId, today.id, "Ben Okafor");

    const result = await scale(db, shopId);
    expect(result.diversBefore).toBe(2);
    expect(result.todaySeats).toMatchObject([
      {
        diverName: "Ben Okafor",
        departureAt: new Date("2026-07-21T15:00:00.000Z"),
        seenEarlierThisSeason: false,
      },
    ]);
  });

  it("leaves out a seat that was canceled or never showed", async () => {
    const { db, shopId } = await freshShop("season-cancelled");
    const earlier = await aDeparture(db, shopId, new Date("2026-06-10T14:00:00.000Z"));
    await aSeat(db, shopId, earlier.id, "Ada Lindqvist", "cancelled");
    await aSeat(db, shopId, earlier.id, "Hugo Marsh", "no_show");
    await aSeat(db, shopId, earlier.id, "Lina Costa");

    expect((await scale(db, shopId)).diversBefore).toBe(1);
  });

  it("leaves out a departure the shop deleted", async () => {
    const { db, shopId } = await freshShop("season-deleted");
    const earlier = await aDeparture(db, shopId, new Date("2026-06-10T14:00:00.000Z"));
    await aSeat(db, shopId, earlier.id, "Ada Lindqvist");
    await db.update(tripsWithDeleted).set({ deletedAt: NOW });

    const result = await scale(db, shopId);
    expect(result.diversBefore).toBe(0);
    expect(result.firstBoatOfSeason).toBe(false);
  });

  it("leaves out a season that has not started yet", async () => {
    const { db, shopId } = await freshShop("season-before-start");
    const lastYear = await aDeparture(db, shopId, new Date("2025-11-02T14:00:00.000Z"));
    await aSeat(db, shopId, lastYear.id, "Ada Lindqvist");

    expect((await scale(db, shopId)).diversBefore).toBe(0);
  });

  it("reads today's seats in boarding order", async () => {
    const { db, shopId } = await freshShop("season-order");
    const afternoon = await aDeparture(db, shopId, new Date("2026-07-21T18:00:00.000Z"));
    const morning = await aDeparture(db, shopId, new Date("2026-07-21T11:00:00.000Z"));
    await aSeat(db, shopId, afternoon.id, "Hugo Marsh");
    await aSeat(db, shopId, morning.id, "Ben Okafor");

    expect((await scale(db, shopId)).todaySeats.map((seat) => seat.diverName)).toEqual([
      "Ben Okafor",
      "Hugo Marsh",
    ]);
  });

  /**
   * **Two seats on one boat at one instant: the name decides, not the uuid.**
   *
   * The order of `todaySeats` is what picks the diver the home *names* —
   * `factOfScaleFor` walks it and stops at the seat that crosses the hundred —
   * so an arbitrary order means an arbitrary diver in the sentence. The tie is
   * guaranteed under the frozen clock (`createBooking` stamps `created_at`
   * from the application clock) and reachable in production for a party
   * written in one transaction.
   *
   * The `created_at` and the ids are both forced, because **the id is the
   * confounder under test**: the alphabetically-first diver is given the
   * *higher* uuid, so the old `asc(bookings.id)` clause answers the exact
   * opposite every time rather than half the time.
   */
  it("breaks a shared-instant tie on the diver's name, not on whichever uuid sorted higher", async () => {
    const { db, shopId } = await freshShop("season-uuid-tie");
    const boat = await aDeparture(db, shopId, new Date("2026-07-21T11:00:00.000Z"));
    const zulu = await aSeat(db, shopId, boat.id, "Zulu Mbeki");
    const alpha = await aSeat(db, shopId, boat.id, "Alpha Nord");

    const together = new Date("2026-07-21T09:00:00.000Z");
    const lower = "00000000-0000-4000-8000-000000000001";
    const higher = "00000000-0000-4000-8000-000000000002";
    await db
      .update(bookings)
      .set({ createdAt: together, id: lower })
      .where(eq(bookings.id, zulu.id));
    await db
      .update(bookings)
      .set({ createdAt: together, id: higher })
      .where(eq(bookings.id, alpha.id));

    expect((await scale(db, shopId)).todaySeats.map((seat) => seat.diverName)).toEqual([
      "Alpha Nord",
      "Zulu Mbeki",
    ]);
  });

  it("calls today's boat the season's first when nothing sailed before it", async () => {
    const { db, shopId } = await freshShop("season-first-boat");
    await aDeparture(db, shopId, new Date("2026-07-21T15:00:00.000Z"));
    expect((await scale(db, shopId)).firstBoatOfSeason).toBe(true);
  });

  it("does not, once anything sailed earlier this season", async () => {
    const { db, shopId } = await freshShop("season-not-first-boat");
    await aDeparture(db, shopId, new Date("2026-06-10T14:00:00.000Z"));
    await aDeparture(db, shopId, new Date("2026-07-21T15:00:00.000Z"));
    expect((await scale(db, shopId)).firstBoatOfSeason).toBe(false);
  });

  it("does, when the only earlier departures fall before the season started", async () => {
    const { db, shopId } = await freshShop("season-first-after-break");
    await aDeparture(db, shopId, new Date("2025-11-02T14:00:00.000Z"));
    await aDeparture(db, shopId, new Date("2026-07-21T15:00:00.000Z"));
    expect((await scale(db, shopId)).firstBoatOfSeason).toBe(true);
  });

  it("never reads another shop's departures or seats", async () => {
    // The seeded fixture is a second shop with a full board, so every case in
    // this file already runs against a database with somebody else's
    // departures in it. This one says so on purpose: a neighbour's earlier
    // season departure must not take this shop's first boat away, and a
    // neighbour's divers must not count toward this shop's hundred.
    const { db, shopId } = await freshShop("season-tenant-isolation");
    const [neighbour] = await db
      .insert(shops)
      .values({ name: "Neighbour", slug: "season-neighbour", timezone: ZONE })
      .returning();
    if (!neighbour) throw new Error("neighbor insert failed");
    const theirs = await aDeparture(db, neighbour.id, new Date("2026-06-10T14:00:00.000Z"));
    await aSeat(db, neighbour.id, theirs.id, "Someone Else");
    await aDeparture(db, shopId, new Date("2026-07-21T15:00:00.000Z"));

    const result = await scale(db, shopId);
    expect(result.firstBoatOfSeason).toBe(true);
    expect(result.diversBefore).toBe(0);
  });

  it("says no first boat on a day with no departure at all", async () => {
    const { db, shopId } = await freshShop("season-no-boat-today");
    await aDeparture(db, shopId, new Date("2026-07-25T15:00:00.000Z"));
    expect((await scale(db, shopId)).firstBoatOfSeason).toBe(false);
  });

  it("refuses a season start the calendar does not have", async () => {
    const { db, shopId } = await freshShop("season-check-constraint");
    await expect(
      db.update(shops).set({ seasonStartMonth: 2, seasonStartDay: 30 }),
    ).rejects.toThrow();
    expect(shopId).toBeTruthy();
  });
});
