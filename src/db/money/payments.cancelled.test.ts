import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { getBookingPayment, setBookingPayment } from "./payments";

const ctx = fileScopedShopContext();

async function cancelledSeat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  const bookingId = entry.booking.id;
  await setBookingPayment(db, { shopId: shop.id, bookingId, status: "unpaid", currency: "usd" });
  const outcome = await cancelBooking(db, shop.id, bookingId);
  expect(outcome.ok).toBe(true);
  return { db, shopId: shop.id, bookingId };
}

describe("setBookingPayment on a cancelled seat", () => {
  it.each(["paid", "deposit_paid"] as const)(
    "refuses a hand mark of %s and writes nothing",
    async (status) => {
      const { db, shopId, bookingId } = await cancelledSeat();
      const before = await getBookingPayment(db, shopId, bookingId);
      const saved = await setBookingPayment(db, {
        shopId,
        bookingId,
        status,
        currency: "usd",
        amountCents: 1000,
      });
      expect(saved).toBeNull();
      expect(await getBookingPayment(db, shopId, bookingId)).toEqual(before);
    },
  );

  it.each(["waived", "refunded", "unpaid"] as const)(
    "still takes a hand mark of %s",
    async (status) => {
      const { db, shopId, bookingId } = await cancelledSeat();
      const saved = await setBookingPayment(db, { shopId, bookingId, status, currency: "usd" });
      expect(saved?.status).toBe(status);
    },
  );

  it("still takes a provider's late paid event", async () => {
    const { db, shopId, bookingId } = await cancelledSeat();
    const saved = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 1000,
      provider: "stripe",
      providerRef: "pi_late",
      operation: "checkout_settled",
    });
    expect(saved?.status).toBe("paid");
  });
});
