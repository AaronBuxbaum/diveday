import { describe, expect, it } from "vitest";
import { paymentOperationIntents } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { getBookingPayment } from "./payments";

const ctx = fileScopedShopContext();

async function seatWithRefundStarted() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  const bookingId = entry.booking.id;
  await db
    .insert(paymentOperationIntents)
    .values({ shopId: shop.id, bookingId, kind: "refund", status: "started" });
  return { db, shopId: shop.id, bookingId };
}

describe("setBookingPayment while a refund is under way", () => {
  it("refuses a hand mark and writes nothing", async () => {
    const { db, shopId, bookingId } = await seatWithRefundStarted();
    const before = await getBookingPayment(db, shopId, bookingId);
    const saved = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 4200,
    });
    expect(saved).toBeNull();
    expect(await getBookingPayment(db, shopId, bookingId)).toEqual(before);
  });

  it("still records the refund's own write", async () => {
    const { db, shopId, bookingId } = await seatWithRefundStarted();
    const saved = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "refunded",
      currency: "usd",
      operation: "cancellation_refund",
    });
    expect(saved?.status).toBe("refunded");
  });
});
