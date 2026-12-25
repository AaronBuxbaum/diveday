import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { sourcesThatPaidSeat } from "./seat-checkouts";

const ctx = fileScopedShopContext();

const checkoutsThatPaidSeat = async (...seat: Parameters<typeof sourcesThatPaidSeat>) =>
  (await sourcesThatPaidSeat(...seat)).checkouts;

describe("the checkouts of sourcesThatPaidSeat", () => {
  it("names no checkout before any money lands, even one that covers the seat", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);

    expect(await checkoutsThatPaidSeat(ctx.db, two.shopId, two.bookingId)).toEqual([]);
  });

  it("names each checkout whose money landed, with what it put on the seat and has refunded", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    expect(await checkoutsThatPaidSeat(ctx.db, two.shopId, two.bookingId)).toEqual([
      {
        id: two.checkoutIds.deposit,
        stripeSessionId: two.sessionIds.deposit,
        refundedCents: 0,
        capturedOnSeatCents: DEPOSIT_CENTS,
        paidSinceRefund: true,
      },
    ]);
    await two.pay("balance");
    await two.refunded("deposit", 1_000);

    const paidBy = await checkoutsThatPaidSeat(ctx.db, two.shopId, two.bookingId);

    expect(paidBy).toHaveLength(2);
    expect(paidBy).toContainEqual({
      id: two.checkoutIds.deposit,
      stripeSessionId: two.sessionIds.deposit,
      refundedCents: 1_000,
      capturedOnSeatCents: DEPOSIT_CENTS,
      paidSinceRefund: true,
    });
    expect(paidBy).toContainEqual({
      id: two.checkoutIds.balance,
      stripeSessionId: two.sessionIds.balance,
      refundedCents: 0,
      capturedOnSeatCents: DEPOSIT_CENTS + BALANCE_CENTS,
      paidSinceRefund: true,
    });
  });

  it("never names another shop's checkouts for the seat", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");

    expect(
      await checkoutsThatPaidSeat(ctx.db, "00000000-0000-4000-8000-000000000000", two.bookingId),
    ).toEqual([]);
  });
});

describe("sourcesThatPaidSeat", () => {
  it("names the invoice whose money landed on the seat beside the checkouts", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    expect((await sourcesThatPaidSeat(ctx.db, two.shopId, two.bookingId)).invoiceIds).toEqual([]);

    await two.pay("balance");

    const paidBy = await sourcesThatPaidSeat(ctx.db, two.shopId, two.bookingId);
    expect(paidBy.invoiceIds).toEqual([two.sessionIds.balance]);
    expect(paidBy.checkouts.map((checkout) => checkout.id)).toEqual([two.checkoutIds.deposit]);
    expect(
      (await sourcesThatPaidSeat(ctx.db, "00000000-0000-4000-8000-000000000000", two.bookingId))
        .invoiceIds,
    ).toEqual([]);
  });
});
