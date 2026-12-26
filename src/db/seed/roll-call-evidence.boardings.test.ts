import { and, eq, gt } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import {
  bookings,
  cards as cardsTable,
  crewMarks,
  seatMarks,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { bringDemoBoatsAtSeaHome, createDemoShop } from "@/db/seed";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext, unseededTestDb } from "@/test/db";

async function boardedSeats() {
  const { db, shop } = await seededShopContext({ history: true });
  const marks = await db
    .select({
      tripId: bookings.tripId,
      bookingId: bookings.id,
      personId: bookings.personId,
      checkpoint: seatMarks.checkpoint,
      occurredAt: seatMarks.occurredAt,
      word: seatMarks.readinessStatus,
      cards: seatMarks.certificationSnapshot,
      startsAt: tripsWithDeleted.startsAt,
    })
    .from(seatMarks)
    .innerJoin(bookings, eq(bookings.id, seatMarks.bookingId))
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(seatMarks.shopId, shop.id), eq(seatMarks.statementStatus, "boarded")));
  return { db, shop, marks, atDeparture: marks.filter((mark) => mark.checkpoint === "departure") };
}

afterEach(() => vi.unstubAllEnvs());

describe("a seeded boarding keeps what the app would have kept", () => {
  it("holds the diver's cards as they stood at the rail", async () => {
    const { db, atDeparture } = await boardedSeats();
    const owned = await db
      .select({ personId: cardsTable.personId, identifier: cardsTable.identifier })
      .from(cardsTable);
    const held = new Set(owned.map((card) => `${card.personId} ${card.identifier}`));
    expect(atDeparture.length).toBeGreaterThan(0);
    for (const { personId, cards, occurredAt } of atDeparture) {
      expect(cards?.length).toBeGreaterThan(0);
      for (const card of cards ?? []) {
        expect(held).toContain(`${personId} ${card.identifier}`);
        expect(Date.parse(card.reviewedAt ?? "")).toBeLessThanOrEqual(occurredAt.getTime());
      }
    }
  });

  it("says ready at every count, of a diver the app itself calls ready", async () => {
    const { db, shop, marks } = await boardedSeats();
    expect(new Set(marks.map((mark) => mark.word))).toEqual(new Set(["ready"]));
    const ready = new Set<string>();
    for (const tripId of new Set(marks.map((mark) => mark.tripId)))
      for (const seat of await listTripReadiness(db, shop.id, tripId))
        if (seat.readiness.status === "ready") ready.add(seat.booking.id);
    expect(marks.filter((mark) => !ready.has(mark.bookingId))).toEqual([]);
  });

  it("counts nobody aboard a boat that has not sailed", async () => {
    const { marks } = await boardedSeats();
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.filter((mark) => mark.startsAt > nowDate())).toEqual([]);
  });

  it("says ready of the last pair the later tick brings back aboard", async () => {
    vi.stubEnv("DIVEDAY_CLOCK", "2026-12-22T17:10:00.000Z");
    const db = await unseededTestDb();
    const { slug } = await createDemoShop(db, { shape: "history", slug: "last-pair" });
    const words = () =>
      db
        .select({ word: seatMarks.readinessStatus })
        .from(seatMarks)
        .innerJoin(shops, eq(shops.id, seatMarks.shopId))
        .where(and(eq(shops.slug, slug), eq(seatMarks.statementStatus, "boarded")));
    const atSea = await words();
    expect(await bringDemoBoatsAtSeaHome(db, new Date("2026-12-22T23:10:00.000Z"))).toBe(1);
    const home = await words();
    expect(home.length).toBeGreaterThan(atSea.length);
    expect(new Set(home.map(({ word }) => word))).toEqual(new Set(["ready"]));
  });

  it.each([
    ["before the dawn boat sails", "2026-12-22T09:10:00.000Z"],
    ["while the dawn boat is out", "2026-12-22T12:00:00.000Z"],
  ])("writes no count ahead of its time in a demo built %s", async (_when, clock) => {
    vi.stubEnv("DIVEDAY_CLOCK", clock);
    const db = await unseededTestDb();
    await createDemoShop(db, { shape: "history", slug: "early-shop" });
    const seats = await db.select().from(seatMarks);
    expect(seats.length).toBeGreaterThan(0);
    expect(await db.select().from(seatMarks).where(gt(seatMarks.occurredAt, nowDate()))).toEqual(
      [],
    );
    expect(await db.select().from(crewMarks).where(gt(crewMarks.occurredAt, nowDate()))).toEqual(
      [],
    );
  });
});
