import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, gearItems, gearReservations } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { cancelBooking, createBooking, splitBookingIdentity } from "./bookings";
import { bookVisitor, seededContextFor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

describe("a held seat whose earlier life had rental gear set aside", () => {
  it("can still be split off to a new diver", async () => {
    const { db, shop, open } = await seededContext();
    const night = (await upcomingTripsWithCounts(db, shop.id)).find((trip) =>
      trip.title.startsWith("Night Dive"),
    );
    const [staffer] = await listStaff(db, shop.id);
    const [unit] = await db
      .select({ id: gearItems.id })
      .from(gearItems)
      .where(and(eq(gearItems.shopId, shop.id), eq(gearItems.status, "in_service")))
      .limit(1);
    if (!night || !staffer || !unit) throw new Error("seeded fixtures missing");
    const nora = await bookVisitor(db, shop.id, open.id);
    if (!nora.ok) throw new Error("setup booking failed");
    const first = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      personId: nora.personId,
    });
    if (!first.ok) throw new Error("first booking failed");
    await db.insert(gearReservations).values({
      shopId: shop.id,
      gearItemId: unit.id,
      bookingId: first.bookingId,
      reservedFrom: "2026-01-05",
      reservedUntil: "2026-01-05",
    });
    expect((await cancelBooking(db, shop.id, first.bookingId)).ok).toBe(true);
    const again = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      personId: nora.personId,
      fromNameMatch: { typedName: "Ben Quinn" },
    });
    if (!again.ok) throw new Error("rebooking failed");
    expect(again).toMatchObject({ bookingId: first.bookingId, identityUnconfirmed: true });

    const split = await splitBookingIdentity(db, {
      shopId: shop.id,
      bookingId: first.bookingId,
      actorPersonId: staffer.person.id,
      fullName: "Ben Quinn",
      adultAttested: true,
    });
    expect(split).toMatchObject({ ok: true });
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, first.bookingId));
    expect(seat?.personId).not.toBe(nora.personId);
  });
});
