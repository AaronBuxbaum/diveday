import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listBookingPaymentEvents, setSeatSource } from "@/db/money/payments";
import { bookings, checkoutsOfEitherPurpose, stripeRefundFailures } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  type CheckoutName,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { recordStripeRefundFailure } from "./refund-failures";

const ctx = fileScopedShopContext();

const fail = (name: CheckoutName, id: string, amountCents: number) => {
  advanceClock();
  return recordStripeRefundFailure(ctx.db, {
    stripeAccountId: "acct_two_checkouts",
    paymentIntentId: `pi_two_${name}`,
    refund: { id, amountCents, currency: "usd", status: "failed", failureReason: null },
    occurredAt: nowDate(),
  });
};

const failuresWritten = () =>
  ctx.db
    .select({
      refundId: stripeRefundFailures.stripeRefundId,
      amountCents: stripeRefundFailures.amountCents,
      bookingId: stripeRefundFailures.bookingId,
      owedUntilRefundedCents: stripeRefundFailures.owedUntilRefundedCents,
    })
    .from(stripeRefundFailures)
    .where(eq(stripeRefundFailures.stripeAccountId, "acct_two_checkouts"));

async function depositPaid() {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  return two;
}

describe("a failed refund that puts nothing back", () => {
  it.each([0, -500, 12.5, Number.NaN])("an amount of %s cents", async (amountCents) => {
    const two = await depositPaid();
    await two.refunded("deposit", DEPOSIT_CENTS);
    expect(await fail("deposit", "re_odd", amountCents)).toEqual({ status: "not_recorded" });
    expect(await two.refundedOn("deposit")).toBe(DEPOSIT_CENTS);
    expect(await failuresWritten()).toEqual([]);
  });

  it("a checkout still waiting to be paid", async () => {
    await depositPaid();
    expect(await fail("balance", "re_early", 1_000)).toEqual({ status: "not_found" });
    expect(await failuresWritten()).toEqual([]);
  });

  it("a checkout whose refund has not arrived: written down for when it does", async () => {
    const two = await depositPaid();
    expect(await fail("deposit", "re_ahead", 1_000)).toEqual({ status: "not_recorded" });
    expect(await failuresWritten()).toEqual([
      { refundId: "re_ahead", amountCents: 1_000, bookingId: null, owedUntilRefundedCents: 0 },
    ]);
    expect(await fail("deposit", "re_ahead", 1_000)).toEqual({ status: "already_recorded" });
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  });
});

describe("a failed refund the checkout takes back and the seat does not", () => {
  it.each(["dive_package", "trip_credit"] as const)(
    "a seat since paid with %s",
    async (provider) => {
      const two = await depositPaid();
      await two.refunded("deposit", DEPOSIT_CENTS);
      advanceClock();
      await setSeatSource(ctx.db, {
        shopId: two.shopId,
        bookingId: two.bookingId,
        status: "paid",
        amountCents: 0,
        currency: "usd",
        provider,
        source: { from: provider },
      });
      expect(await fail("deposit", "re_since", DEPOSIT_CENTS)).toEqual({ status: "reversed" });
      expect(await two.refundedOn("deposit")).toBe(0);
      expect(await two.seat()).toMatchObject({ status: "paid", provider });
    },
  );

  it("a seat with no payment of its own", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await ctx.db
      .update(checkoutsOfEitherPurpose)
      .set({
        status: "completed",
        completedAt: nowDate(),
        refundedCents: 1_000,
        settledTotalCents: DEPOSIT_CENTS,
      })
      .where(eq(checkoutsOfEitherPurpose.id, two.checkoutIds.deposit));
    expect(await fail("deposit", "re_no_seat", 1_000)).toEqual({ status: "reversed" });
    expect(await two.refundedOn("deposit")).toBe(0);
    expect(await two.seat()).toBeNull();
  });

  it("a seat booked again since the desk handed the rest back", async () => {
    const two = await depositPaid();
    await two.refunded("deposit", 1_000);
    const { shopId, bookingId } = two;
    advanceClock();
    await setSeatSource(ctx.db, {
      shopId,
      bookingId,
      status: "refunded",
      currency: "usd",
      source: { from: "decision" },
    });
    advanceClock();
    await ctx.db
      .update(bookings)
      .set({ seatReopenedAt: nowDate() })
      .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)));
    const before = await listBookingPaymentEvents(ctx.db, shopId, bookingId);
    expect(await fail("deposit", "re_reopened", 1_000)).toEqual({ status: "reversed" });
    expect(await two.refundedOn("deposit")).toBe(0);
    expect(await listBookingPaymentEvents(ctx.db, shopId, bookingId)).toEqual(before);
  });

  it("a refunded seat whose entry before the refund held no money", async () => {
    const two = await depositPaid();
    await two.refunded("deposit", DEPOSIT_CENTS);
    advanceClock();
    await setSeatSource(ctx.db, {
      shopId: two.shopId,
      bookingId: two.bookingId,
      status: "refunded",
      currency: "usd",
      provider: "stripe",
      providerRef: "re_twice",
      source: { from: "decision" },
    });
    expect(await fail("deposit", "re_twice", DEPOSIT_CENTS)).toEqual({ status: "reversed" });
    expect(await two.refundedOn("deposit")).toBe(0);
  });
});
