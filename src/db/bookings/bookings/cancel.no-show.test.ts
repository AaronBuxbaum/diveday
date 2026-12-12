import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { selfCancelBooking } from "./cancel";

const ctx = fileScopedShopContext();

describe("selfCancelBooking on a seat the crew marked a no-show", () => {
  it("refuses from the diver's own link and leaves the no-show standing", async () => {
    const { db, shop } = ctx;
    const [trip] = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    if (!trip) throw new Error("demo trip missing");
    const [entry] = await getTripRoster(db, shop.id, trip.id);
    if (!entry) throw new Error("demo booking missing");
    const seat = and(eq(bookings.id, entry.booking.id), eq(bookings.shopId, shop.id));
    await db.update(bookings).set({ status: "no_show" }).where(seat);

    const outcome = await selfCancelBooking(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      withUnclaimedParty: true,
    });

    expect(outcome).toEqual({ ok: false, reason: "not_cancellable" });
    const [row] = await db.select({ status: bookings.status }).from(bookings).where(seat);
    expect(row?.status).toBe("no_show");
  });
});
