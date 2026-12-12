import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { moveBooking } from "@/db/bookings/bookings";
import { bookings, diveParticipationNotes } from "@/db/schema";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { recordDiveParticipation } from "@/features/after-the-dive/dive-participation";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

describe("moveBooking after a participation note", () => {
  it("refuses by name a seat that carries a participation note but no roll call mark", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const reef = trips.find((trip) => trip.title === "Two-Tank Reef — Molasses & French");
    if (!reef) throw new Error("reef missing");
    const other = trips.find((trip) => trip.id !== reef.id && trip.startsAt > reef.startsAt);
    if (!other) throw new Error("other missing");
    const [staff] = await listStaff(db, shop.id);
    const [seat] = await getTripRoster(db, shop.id, reef.id);
    if (!staff || !seat) throw new Error("fixtures missing");
    const noted = await recordDiveParticipation(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seat.booking.id,
      diveNumber: 1,
      participation: "sat_out",
      recordedByPersonId: staff.person.id,
    });
    expect(noted).toEqual({ ok: true });

    const moved = await moveBooking(db, {
      shopId: shop.id,
      fromTripId: reef.id,
      toTripId: other.id,
      bookingId: seat.booking.id,
    });

    expect(moved).toEqual({ ok: false, reason: "roll_call_started" });
    const [still] = await db
      .select({ tripId: bookings.tripId })
      .from(bookings)
      .where(eq(bookings.id, seat.booking.id));
    expect(still?.tripId).toBe(reef.id);
    const notes = await db
      .select({ tripId: diveParticipationNotes.tripId })
      .from(diveParticipationNotes)
      .where(
        and(
          eq(diveParticipationNotes.shopId, shop.id),
          eq(diveParticipationNotes.bookingId, seat.booking.id),
        ),
      );
    expect(notes).toEqual([{ tripId: reef.id }]);
  });
});
