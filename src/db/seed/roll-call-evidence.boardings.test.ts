import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listTripReadiness } from "@/db/boarding/readiness";
import { bookings, seatMarks, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";

async function boardedSeats() {
  const { db, shop } = await seededShopContext({ history: true });
  const marks = await db
    .select({
      tripId: bookings.tripId,
      bookingId: bookings.id,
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

describe("a seeded boarding keeps what the app would have kept", () => {
  it("holds the diver's cards as they stood at the rail", async () => {
    const { atDeparture } = await boardedSeats();
    expect(atDeparture.length).toBeGreaterThan(0);
    for (const { cards, occurredAt } of atDeparture) {
      expect(cards?.length).toBeGreaterThan(0);
      for (const card of cards ?? [])
        expect(Date.parse(card.reviewedAt ?? "")).toBeLessThanOrEqual(occurredAt.getTime());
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
});
