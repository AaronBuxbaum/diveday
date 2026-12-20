import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { listUnfinished } from "@/db/platform/unfinished";
import { paymentOperationIntents } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { SETTLEMENT_ON_CANCELLED_SEAT } from "./payment-operations";
import { getBookingPayment, setBookingPayment, setBookingPaymentIfNotFinal } from "./payments";

const ctx = fileScopedShopContext();

async function unpaidSeat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  const bookingId = entry.booking.id;
  await setBookingPayment(db, { shopId: shop.id, bookingId, status: "unpaid", currency: "usd" });
  return { db, shopId: shop.id, bookingId };
}

async function cancelledSeat() {
  const seat = await unpaidSeat();
  const outcome = await cancelBooking(seat.db, seat.shopId, seat.bookingId);
  expect(outcome.ok).toBe(true);
  return seat;
}

function settleCheckout(seat: Awaited<ReturnType<typeof unpaidSeat>>) {
  return seat.db.transaction((tx) =>
    setBookingPaymentIfNotFinal(tx, {
      shopId: seat.shopId,
      bookingId: seat.bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 1000,
      provider: "stripe",
      providerRef: "cs_paid_once",
      operation: "checkout_settled",
    }),
  );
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

  it.each([
    ["checkout_settled", "stripe"],
    ["order_settled", "stripe"],
    ["package_consumed", "dive_package"],
    ["trip_credit_redeemed", "trip_credit"],
  ] as const)("refuses a %s receipt and writes nothing", async (operation, provider) => {
    const { db, shopId, bookingId } = await cancelledSeat();
    const before = await getBookingPayment(db, shopId, bookingId);
    const saved = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 1000,
      provider,
      providerRef: "src_after_cancel",
      operation,
    });
    expect(saved).toBeNull();
    expect(await getBookingPayment(db, shopId, bookingId)).toEqual(before);
  });

  it("records the money a failed Stripe refund put back on the cancelled seat", async () => {
    const { db, shopId, bookingId } = await cancelledSeat();
    const saved = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 1000,
      provider: "stripe",
      providerRef: "pi_refund_failed",
      operation: "refund_failed",
    });
    expect(saved).toMatchObject({ status: "paid", amountCents: 1000, provider: "stripe" });
  });

  it.each(["checkout_settled", "order_settled"] as const)(
    "holds a late Stripe %s on a cancelled seat for the desk, once, and writes nothing to the seat",
    async (operation) => {
      const { db, shopId, bookingId } = await cancelledSeat();
      const before = await getBookingPayment(db, shopId, bookingId);
      const settle = () =>
        db.transaction((tx) =>
          setBookingPaymentIfNotFinal(tx, {
            shopId,
            bookingId,
            status: "paid",
            currency: "usd",
            amountCents: 1000,
            provider: "stripe",
            providerRef: "cs_late",
            operation,
          }),
        );
      expect(await settle()).toBeNull();
      expect(await settle()).toBeNull();
      expect(await getBookingPayment(db, shopId, bookingId)).toEqual(before);
      expect(await listUnfinished(db, shopId, "payment_operation")).toEqual([
        expect.objectContaining({
          intent: expect.objectContaining({
            bookingId,
            stripeObjectId: "cs_late",
            amountCents: 1000,
            errorMessage: SETTLEMENT_ON_CANCELLED_SEAT,
          }),
          paidAfterCancel: { amountCents: 1000, currency: "usd" },
        }),
      ]);
    },
  );

  it.each([
    ["manual_mark", null],
    ["package_consumed", "dive_package"],
    ["trip_credit_redeemed", "trip_credit"],
  ] as const)(
    "raises no hold for a refused %s on a cancelled seat",
    async (operation, provider) => {
      const { db, shopId, bookingId } = await cancelledSeat();
      await setBookingPayment(db, {
        shopId,
        bookingId,
        status: "paid",
        currency: "usd",
        amountCents: 1000,
        provider,
        operation,
      });
      expect(
        await db
          .select()
          .from(paymentOperationIntents)
          .where(eq(paymentOperationIntents.bookingId, bookingId)),
      ).toEqual([]);
    },
  );

  it("raises no hold for counter money settled on a cancelled seat", async () => {
    const { db, shopId, bookingId } = await cancelledSeat();
    await db.transaction((tx) =>
      setBookingPaymentIfNotFinal(tx, {
        shopId,
        bookingId,
        status: "paid",
        currency: "usd",
        amountCents: 1000,
        provider: "cash",
        operation: "order_settled",
      }),
    );
    expect(await listUnfinished(db, shopId, "payment_operation")).toEqual([]);
  });

  it("raises no hold when a settlement already on the seat is replayed after the seat was cancelled", async () => {
    const seat = await unpaidSeat();
    expect((await settleCheckout(seat))?.status).toBe("paid");
    expect((await cancelBooking(seat.db, seat.shopId, seat.bookingId)).ok).toBe(true);
    expect(await settleCheckout(seat)).toBeNull();
    expect(await listUnfinished(seat.db, seat.shopId, "payment_operation")).toEqual([]);
  });
});
