import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activityEvents } from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { createBooking, createBookingParty } from "./bookings";

const ctx = fileScopedShopContext();

async function smallBoat() {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Two seats",
    startsAt: new Date("2030-09-14T12:00:00Z"),
    endsAt: new Date("2030-09-14T15:00:00Z"),
    capacity: 2,
  });
  const tripId = mustExist(trip, "the departure just added").id;
  const actorPersonId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const request = { actor: "staff" as const, shopId: shop.id, tripId };
  const seatLines = async () => {
    const rows = await db
      .select({ bookingId: activityEvents.bookingId, code: activityEvents.code })
      .from(activityEvents)
      .where(eq(activityEvents.tripId, tripId));
    return rows;
  };
  return { db, request, trail: { actorPersonId, code: "seat_added" as const }, seatLines };
}

describe("a seat's line on its departure's trail", () => {
  it("is written for the seat that asked for one, and never for a seat refused", async () => {
    const { db, request, trail, seatLines } = await smallBoat();
    const quiet = await createBooking(db, { ...request, fullName: "Bo Quiet" });
    expect(quiet.ok).toBe(true);
    expect(await seatLines()).toEqual([]);

    const told = await createBooking(db, { ...request, trail, fullName: "Ada Told" });
    if (!told.ok) throw new Error(told.reason);
    expect(await seatLines()).toEqual([{ bookingId: told.bookingId, code: "seat_added" }]);

    const refused = await createBooking(db, { ...request, trail, fullName: "Cy Late" });
    expect(refused).toMatchObject({ ok: false, reason: "trip_full" });
    expect(await seatLines()).toEqual([{ bookingId: told.bookingId, code: "seat_added" }]);
  });

  it("is written once for each of a party's seats that asked for one", async () => {
    const { db, request, trail, seatLines } = await smallBoat();
    const party = await createBookingParty(db, [
      { ...request, fullName: "Ada Lead" },
      { ...request, trail, fullName: "Bo Guest" },
    ]);
    if (!party.ok) throw new Error(party.reason);
    expect(await seatLines()).toEqual([
      { bookingId: party.bookings[1]?.bookingId, code: "seat_added" },
    ]);
  });
});
