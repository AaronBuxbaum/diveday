import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import { bookings, paymentOperationIntents, tripsWithDeleted } from "@/db/schema";
import { grantTripCredit, redeemTripCredit } from "@/features/money/trip-credit";
import * as logging from "@/lib/platform/log";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { cancelThenRefund } from "@/test/refund-after-cancel";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import { parkStripeReversal, refundBookingOnCancellation } from "./cancellation";

const ctx = fileScopedShopContext();
const INSIDE_WINDOW = new Date("2031-07-01T12:00:00Z");

function cardThatRefunds() {
  const refundCheckoutSession = vi.fn(async () => ({
    status: "refunded" as const,
    refundId: "re_cancel",
  }));
  return { refundCheckoutSession, checkout: fakeCheckout({ refundCheckoutSession }) };
}

async function depositPaid() {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await ctx.db.update(tripsWithDeleted).set({ cancellationWindowHours: 48 });
  return { two, seat: { shopId: two.shopId, bookingId: two.bookingId, now: INSIDE_WINDOW } };
}

describe("a diver's cancellation that sends nothing back to the card", () => {
  it("fails for a seat of another shop, and moves no money", async () => {
    const { two, seat } = await depositPaid();
    const card = cardThatRefunds();
    expect(
      await cancelThenRefund(ctx.db, { ...seat, shopId: randomUUID() }, card.checkout),
    ).toEqual({ status: "failed" });
    expect(card.refundCheckoutSession).not.toHaveBeenCalled();
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  });

  it("moves no money for a seat staff have put back on the boat", async () => {
    const { two, seat } = await depositPaid();
    const card = cardThatRefunds();
    expect(await refundBookingOnCancellation(ctx.db, seat, card.checkout)).toEqual({
      status: "not_owed",
    });
    expect(card.refundCheckoutSession).not.toHaveBeenCalled();
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  });

  it("leaves a turned-away diver's money to a person, inside the window too", async () => {
    const { two, seat } = await depositPaid();
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled", turnedAwayAt: INSIDE_WINDOW, turnedAwayReason: "payment" })
      .where(eq(bookings.id, two.bookingId));
    const card = cardThatRefunds();
    expect(await cancelThenRefund(ctx.db, seat, card.checkout)).toEqual({
      status: "manual",
      reason: "turned_away",
    });
    expect(card.refundCheckoutSession).not.toHaveBeenCalled();
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  });

  it("gives trip credit back as credit, and answers the same the second time", async () => {
    const { shop, booking, grant, redeem } = await tripCreditTestFixture(ctx.db, ctx.shop);
    await grantTripCredit(ctx.db, grant);
    await redeemTripCredit(ctx.db, redeem);
    await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));
    const card = cardThatRefunds();
    for (const _tap of ["first", "second"]) {
      advanceClock();
      expect(
        await cancelThenRefund(ctx.db, { shopId: shop.id, bookingId: booking.id }, card.checkout),
      ).toEqual({ status: "credit_returned" });
    }
    expect(card.refundCheckoutSession).not.toHaveBeenCalled();
    expect(await getBookingPayment(ctx.db, shop.id, booking.id)).toMatchObject({
      status: "unpaid",
      provider: "trip_credit_returned",
    });
  });
});

it("reads the trip's cancellation window against today when no time is given", async () => {
  const { two } = await depositPaid();
  const card = cardThatRefunds();
  expect(
    await cancelThenRefund(ctx.db, { shopId: two.shopId, bookingId: two.bookingId }, card.checkout),
  ).toEqual({ status: "refunded", amountCents: DEPOSIT_CENTS });
});

describe("handing a Stripe reversal to a person", () => {
  const parkedFor = (chargeId: string) =>
    ctx.db
      .select({
        checkoutId: paymentOperationIntents.checkoutId,
        orderId: paymentOperationIntents.orderId,
        amountCents: paymentOperationIntents.amountCents,
        note: paymentOperationIntents.errorMessage,
      })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.stripeObjectId, chargeId),
          eq(paymentOperationIntents.status, "started"),
        ),
      )
      .orderBy(asc(paymentOperationIntents.orderId), asc(paymentOperationIntents.errorMessage));

  it("writes one row for each checkout or order and total, however often Stripe repeats it", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    const checkoutId = two.checkoutIds.deposit;
    const orderId = two.checkoutIds.balance;
    const logged = vi.spyOn(logging, "log");
    const reversal = {
      shopId: two.shopId,
      chargeId: "ch_parked",
      reason: "unattributed_refund",
      amountRefundedCents: 1_000,
    } as const;
    for (const _delivery of ["first", "again"]) {
      await parkStripeReversal(ctx.db, {
        ...reversal,
        target: { checkoutId },
        unattributedCents: 400,
      });
      await parkStripeReversal(ctx.db, {
        ...reversal,
        reason: "unrecorded_refund",
        target: { orderId },
      });
      await parkStripeReversal(ctx.db, {
        ...reversal,
        target: { checkoutId },
        amountRefundedCents: 1_500,
        unattributedCents: 500,
      });
    }
    expect(await parkedFor("ch_parked")).toEqual([
      { checkoutId: null, orderId, amountCents: null, note: "unrecorded_refund:1000" },
      { checkoutId, orderId: null, amountCents: 400, note: "unattributed_refund:1000" },
      { checkoutId, orderId: null, amountCents: 500, note: "unattributed_refund:1500" },
    ]);
    const parked = logged.mock.calls.filter(([event]) => event === "stripe_refund.parked");
    expect(parked.map(([, level, fields]) => [level, fields])).toEqual([
      ["warn", { shopId: two.shopId, reason: "unattributed_refund", checkoutId }],
      ["warn", { shopId: two.shopId, reason: "unrecorded_refund", orderId }],
      ["warn", { shopId: two.shopId, reason: "unattributed_refund", checkoutId }],
    ]);
    logged.mockRestore();
  });

  it("parks the same charge again under a second checkout or order", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    const reversal = {
      shopId: two.shopId,
      chargeId: "ch_shared",
      reason: "unattributed_refund",
      amountRefundedCents: 1_000,
    } as const;
    for (const checkoutId of [two.checkoutIds.deposit, two.checkoutIds.balance])
      await parkStripeReversal(ctx.db, { ...reversal, target: { checkoutId } });
    expect((await parkedFor("ch_shared")).map((row) => row.checkoutId).toSorted()).toEqual(
      [two.checkoutIds.deposit, two.checkoutIds.balance].toSorted(),
    );
  });
});
