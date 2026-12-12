import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import {
  checkoutsThatPaidSeat,
  heldFromOtherCheckouts,
  paidAlongsidePointer,
} from "./seat-checkouts";

const ctx = fileScopedShopContext();

describe("checkoutsThatPaidSeat", () => {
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
    });
    expect(paidBy).toContainEqual({
      id: two.checkoutIds.balance,
      stripeSessionId: two.sessionIds.balance,
      refundedCents: 0,
      capturedOnSeatCents: DEPOSIT_CENTS + BALANCE_CENTS,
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

describe("heldFromOtherCheckouts", () => {
  it("counts what every other checkout still holds on the seat", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.refunded("deposit", 1_000);

    expect(
      await heldFromOtherCheckouts(ctx.db, two.shopId, two.bookingId, two.checkoutIds.balance),
    ).toBe(DEPOSIT_CENTS - 1_000);
    expect(
      await heldFromOtherCheckouts(ctx.db, two.shopId, two.bookingId, two.checkoutIds.deposit),
    ).toBe(0);
  });
});

describe("paidAlongsidePointer", () => {
  const paidBy = [
    { id: "a", stripeSessionId: "cs_a", refundedCents: 0, capturedOnSeatCents: 3_000 },
    { id: "b", stripeSessionId: "cs_b", refundedCents: 0, capturedOnSeatCents: 10_000 },
  ];

  it("holds when the checkout paid the seat and the pointer names a checkout that did", () => {
    expect(paidAlongsidePointer(paidBy, "a", "cs_b")).toBe(true);
    expect(paidAlongsidePointer(paidBy, "b", "cs_b")).toBe(true);
  });

  it("refuses a checkout that never paid the seat, or a pointer at anything else", () => {
    expect(paidAlongsidePointer(paidBy, "c", "cs_b")).toBe(false);
    expect(paidAlongsidePointer(paidBy, "a", "re_refund")).toBe(false);
    expect(paidAlongsidePointer(paidBy, "a", null)).toBe(false);
  });
});
