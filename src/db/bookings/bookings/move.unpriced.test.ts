import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking, moveBooking } from "@/db/bookings/bookings";
import { setBookingPayment } from "@/db/money/payments";
import { tripsWithDeleted } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();
const DAY_MS = 24 * 60 * 60 * 1000;

describe("moveBooking from a departure with no stated price", () => {
  it("never says a paid seat owes the whole new fare", async () => {
    const { db, shop } = ctx;
    const from = (await upcomingTripsWithCounts(db, shop.id)).find(
      (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
    );
    const [staff] = await listStaff(db, shop.id);
    if (!from || !staff) throw new Error("seeded trip or staff missing");
    await db
      .update(tripsWithDeleted)
      .set({ priceCents: null })
      .where(eq(tripsWithDeleted.id, from.id));
    const to = await createTrip(db, {
      shopId: shop.id,
      title: "Two-Tank Reef — next week",
      startsAt: new Date(nowMs() + 40 * DAY_MS),
      endsAt: new Date(nowMs() + 40 * DAY_MS + 4 * 60 * 60 * 1000),
      capacity: 6,
      plannedDives: 2,
      priceCents: 12_000,
    });
    if (!to) throw new Error("target trip failed");
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: from.id,
      fullName: "Nora Quinn",
      email: "nora-quinn@example.com",
    });
    if (!seat.ok) throw new Error(`seating failed: ${seat.reason}`);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seat.bookingId,
      status: "paid",
      amountCents: 12_000,
      currency: "usd",
    });

    expect(
      await moveBooking(db, {
        shopId: shop.id,
        fromTripId: from.id,
        toTripId: to.id,
        bookingId: seat.bookingId,
        actorPersonId: staff.person.id,
      }),
    ).toMatchObject({ ok: true, owedCents: null });
  });
});
