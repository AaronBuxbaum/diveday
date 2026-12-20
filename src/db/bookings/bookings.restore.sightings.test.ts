import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { boardingObservations } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking, createBooking, restoreBooking } from "./bookings";
import { bookVisitor, seededContextFor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

async function sightCancelledSeat(db: AppDb, shopId: string, tripId: string, bookingId: string) {
  const [staff] = await listStaff(db, shopId);
  if (!staff) throw new Error("the seeded shop has no staff");
  await db.insert(boardingObservations).values({
    shopId,
    tripId,
    bookingId,
    clientKey: `sighting-${bookingId}`,
    recordedByPersonId: staff.person.id,
    state: "conflict",
    conflictCode: "seat_cancelled",
    settledAt: nowDate(),
  });
}

async function openSightings(db: AppDb, bookingId: string) {
  return db
    .select({ state: boardingObservations.state })
    .from(boardingObservations)
    .where(
      and(
        eq(boardingObservations.bookingId, bookingId),
        inArray(boardingObservations.state, ["pending", "conflict"]),
      ),
    );
}

describe("restoreBooking and the dock's sightings", () => {
  it("spends the seat's open sighting, so the board shows no conflict on a booked seat", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);
    await sightCancelledSeat(db, shop.id, open.id, booked.bookingId);

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("restored");
    expect(await openSightings(db, booked.bookingId)).toEqual([]);
  });

  it("leaves the sighting standing when the restore is refused", async () => {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    await cancelBooking(db, shop.id, booked.bookingId);
    await sightCancelledSeat(db, shop.id, open.id, booked.bookingId);
    const trip = (await upcomingTripsWithCounts(db, shop.id)).find((t) => t.id === open.id);
    if (!trip) throw new Error("trip missing");
    for (let seat = trip.booked; seat < trip.capacity; seat++) {
      const fill = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: open.id,
        fullName: `Fill Seat ${seat}`,
        email: `fill-${seat}@example.com`,
      });
      if (!fill.ok) throw new Error("seat fill failed");
    }

    expect(await restoreBooking(db, shop.id, booked.bookingId)).toBe("trip_full");
    expect(await openSightings(db, booked.bookingId)).toEqual([{ state: "conflict" }]);
  });
});
