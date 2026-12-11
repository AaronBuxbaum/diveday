import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, shops, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { createBookingParty } from "./bookings";
import { lockDeparture, lockSeat } from "./seat-locks";

async function seatOn(db: AppDb, shopId: string) {
  const startsAt = new Date(Date.UTC(2031, 4, 12, 13));
  const trip = await createTrip(db, {
    shopId,
    title: "Seat lock",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 6,
  });
  if (!trip) throw new Error("trip not created");
  const party = await createBookingParty(db, [
    { actor: "staff" as const, shopId, tripId: trip.id, fullName: "Lock Diver" },
  ]);
  if (!party.ok) throw new Error(`seat refused: ${party.reason}`);
  return { tripId: trip.id, bookingId: party.bookings[0].bookingId };
}

describe("lockSeat", () => {
  const ctx = fileScopedShopContext();

  it("returns the departure the seat is on", async () => {
    const { db, shop } = ctx;
    const seat = await seatOn(db, shop.id);
    expect((await lockSeat(db, { shopId: shop.id, bookingId: seat.bookingId }))?.departureId).toBe(
      seat.tripId,
    );
  });

  it("finds no seat in another shop, and none that does not exist", async () => {
    const { db, shop } = ctx;
    const seat = await seatOn(db, shop.id);
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Reef", slug: "other-reef-seat-locks", timezone: "UTC" })
      .returning();
    if (!other) throw new Error("other shop insert failed");
    expect(await lockSeat(db, { shopId: other.id, bookingId: seat.bookingId })).toBeNull();
    expect(
      await lockSeat(db, { shopId: shop.id, bookingId: "00000000-0000-4000-8000-000000000000" }),
    ).toBeNull();
  });
});

describe("lockDeparture", () => {
  const ctx = fileScopedShopContext();

  it("returns the departure's rows and locks the seat under it", async () => {
    const { db, shop } = ctx;
    const seat = await seatOn(db, shop.id);
    const departure = await lockDeparture(
      db,
      db
        .select({ id: tripsWithDeleted.id })
        .from(tripsWithDeleted)
        .where(and(eq(tripsWithDeleted.id, seat.tripId), isNull(tripsWithDeleted.deletedAt))),
    );
    expect(departure.rows).toEqual([{ id: seat.tripId }]);
    const seats = await departure.seatRows(
      db.select({ id: bookings.id }).from(bookings).where(eq(bookings.tripId, seat.tripId)),
    );
    expect(seats).toEqual([{ id: seat.bookingId }]);
  });
});
