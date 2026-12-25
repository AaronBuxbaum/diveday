import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { createBooking } from "./create";
import { setBookingParticipantType } from "./participant-type";

const ctx = fileScopedShopContext();

async function rider() {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id, {
    riderPriceCents: 3_000,
    snorkelerPriceCents: 4_000,
  });
  const [staff] = await listStaff(db, shop.id);
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    participantType: "rider",
    fullName: "Ines Lowe",
  });
  if (!seat.ok || !staff) throw new Error("setup seat failed");
  const toSnorkeler = (bookingId = seat.bookingId) =>
    setBookingParticipantType(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId,
      to: "snorkeler",
      actorPersonId: staff.person.id,
    });
  const type = async () =>
    (await db.select().from(bookings).where(eq(bookings.id, seat.bookingId)))[0]?.participantType;
  return { db, trip, toSnorkeler, type };
}

describe("setBookingParticipantType refusals", () => {
  it("changes no seat on a departure the crew called off", async () => {
    const { db, trip, toSnorkeler, type } = await rider();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(await toSnorkeler()).toEqual({ ok: false, reason: "trip_unavailable" });
    expect(await type()).toBe("rider");
  });

  it("lets a fault that is no refusal through", async () => {
    const { toSnorkeler, type } = await rider();
    await expect(toSnorkeler("not-a-booking-id")).rejects.toThrow();
    expect(await type()).toBe("rider");
  });
});
