import "@/test/harness";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { setTripStatus } from "@/db/trips/trips";
import { grantTripCredit, redeemTripCredit } from "@/features/money/trip-credit";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { openMoneyWorld } from "@/test/seat-money-world";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingOnShopCancellation,
  type ShopCancellationRefundOutcome,
  shopCancellationPaymentStory,
} from "./shop-cancellation";

const ctx = fileScopedShopContext();

const refundCheckoutSession = vi.fn(async () => ({ status: "failed" as const }));
const card = fakeCheckout({ refundCheckoutSession });

type Seat = { shopId: string; bookingId: string };
const WAYS = [
  ["staff who may refund", (seat: Seat) => refundBookingOnShopCancellation(ctx.db, seat, card)],
  ["staff who may not", (seat: Seat) => queueBookingRefundOnShopCancellation(ctx.db, seat)],
] as const;

describe.each(WAYS)("a trip called off by %s", (_who, callOff) => {
  it("gives trip credit back as credit, however often it is asked", async () => {
    const { shop, booking, grant, redeem } = await tripCreditTestFixture(ctx.db, ctx.shop);
    await grantTripCredit(ctx.db, grant);
    await redeemTripCredit(ctx.db, redeem);
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.id, booking.id)));
    const seat = { shopId: shop.id, bookingId: booking.id };
    for (const _pass of ["first", "resumed"]) {
      advanceClock();
      expect(await callOff(seat)).toEqual({ status: "credit_returned" });
    }
    expect(await getBookingPayment(ctx.db, shop.id, booking.id)).toMatchObject({
      status: "unpaid",
      provider: "trip_credit_returned",
    });
    expect(refundCheckoutSession).not.toHaveBeenCalled();
  });

  it("gives package dives back, and says so again on a resumed pass", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "covers the seat" });
    const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
    await setTripStatus(ctx.db, { ...world, status: "cancelled" });
    for (const _pass of ["first", "resumed"]) {
      advanceClock();
      expect(await callOff(seat)).toEqual({ status: "dive_returned" });
      expect((await world.books(ctx.db)).seats.ana).toMatchObject({
        divesSpent: 0,
        status: "unpaid",
      });
    }
    expect(refundCheckoutSession).not.toHaveBeenCalled();
  });

  it("owes nothing on a seat nobody paid for", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    expect(await callOff({ shopId: world.shopId, bookingId: world.seatIds.ana })).toEqual({
      status: "unpaid",
    });
  });
});

it("leaves a package mark with no dives behind it to a person", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
  await setSeatSource(ctx.db, {
    ...seat,
    status: "paid",
    amountCents: 0,
    currency: "usd",
    provider: "dive_package",
    source: { from: "dive_package" },
  });
  expect(await refundBookingOnShopCancellation(ctx.db, seat, card)).toEqual({
    status: "manual",
    reason: "not_stripe",
  });
});

it.each<[ShopCancellationRefundOutcome, ReturnType<typeof shopCancellationPaymentStory>]>([
  [{ status: "credit_returned" }, "credit_returned"],
  [{ status: "unpaid" }, "none"],
  [{ status: "dive_returned" }, "none"],
  [{ status: "refunded", amountCents: 1 }, "refunded"],
  [{ status: "already_refunded" }, "refunded"],
  [{ status: "queued" }, "refund_owed"],
  [{ status: "manual", reason: "not_stripe" }, "refund_owed"],
  [{ status: "in_progress" }, "refund_owed"],
  [{ status: "needs_reconciliation" }, "refund_owed"],
  [{ status: "failed" }, "refund_owed"],
])("tells the diver, for %o: %s", (outcome, story) => {
  expect(shopCancellationPaymentStory(outcome)).toBe(story);
});
