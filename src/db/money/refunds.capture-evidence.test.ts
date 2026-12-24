import { describe, expect, it, vi } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import { refundBookingOnShopCancellation } from "./refunds";

const ctx = fileScopedShopContext();

async function seat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!trip) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Ari Evidence",
      email: "ari@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingId = party.bookings[0]?.bookingId;
  if (!bookingId) throw new Error("booking missing");
  return { db, shopId: shop.id, bookingId };
}

const checkViolation = { cause: expect.objectContaining({ code: "23514" }) };

describe("a captured Stripe payment's evidence", () => {
  it.each([
    ["deposit_paid", { providerRef: "cs_evidence" }],
    ["paid", { providerRef: "cs_evidence" }],
    ["partly_refunded", { providerRef: "cs_evidence" }],
    ["paid", { amountCents: 18_000 }],
  ] as const)(
    "is refused as %s without an amount and a provider reference",
    async (status, partial) => {
      const { db, shopId, bookingId } = await seat();
      await expect(
        setBookingPayment(db, {
          shopId,
          bookingId,
          status,
          currency: "usd",
          provider: "stripe",
          ...partial,
        }),
      ).rejects.toMatchObject(checkViolation);
    },
  );

  it("is not asked of a counter mark or a Stripe refund", async () => {
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, { shopId, bookingId, status: "paid", currency: "usd" });
    const refunded = await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "refunded",
      currency: "usd",
      provider: "stripe",
    });
    expect(refunded?.status).toBe("refunded");
  });
});

describe("a Stripe capture of nothing", () => {
  it("is handed to staff, never refunded at Stripe, when the shop cancels", async () => {
    const { db, shopId, bookingId } = await seat();
    await setBookingPayment(db, {
      shopId,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: 0,
      provider: "stripe",
      providerRef: "cs_free",
    });
    const refundCheckoutSession = vi.fn();
    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId, bookingId },
      fakeCheckout({ refundCheckoutSession }),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_refundable" });
    expect(refundCheckoutSession).not.toHaveBeenCalled();
  });
});
