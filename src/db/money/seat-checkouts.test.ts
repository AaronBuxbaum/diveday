import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import {
  checkoutsThatPaidSeat,
  heldOnOtherSources,
  paidAlongsidePointer,
  sourcesThatPaidSeat,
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

describe("heldOnOtherSources", () => {
  it("counts what every other checkout still holds on the seat, and what it gave back", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.refunded("deposit", 1_000);

    expect(
      await heldOnOtherSources(ctx.db, two.shopId, two.bookingId, {
        checkoutId: two.checkoutIds.balance,
      }),
    ).toEqual({ heldCents: DEPOSIT_CENTS - 1_000, refundedCents: 1_000 });
    expect(
      await heldOnOtherSources(ctx.db, two.shopId, two.bookingId, {
        checkoutId: two.checkoutIds.deposit,
      }),
    ).toEqual({ heldCents: 0, refundedCents: 0 });
  });

  it("counts every checkout beside an order", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");

    expect(
      await heldOnOtherSources(ctx.db, two.shopId, two.bookingId, {
        orderId: two.checkoutIds.balance,
      }),
    ).toEqual({ heldCents: DEPOSIT_CENTS, refundedCents: 0 });
  });

  it("counts what an order invoice still holds beside a checkout, and what it gave back", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("balance");
    await two.refunded("balance", 1_000);

    expect(
      await heldOnOtherSources(ctx.db, two.shopId, two.bookingId, {
        checkoutId: two.checkoutIds.deposit,
      }),
    ).toEqual({ heldCents: BALANCE_CENTS - 1_000, refundedCents: 1_000 });
    expect(
      await heldOnOtherSources(ctx.db, "00000000-0000-4000-8000-000000000000", two.bookingId, {
        checkoutId: two.checkoutIds.deposit,
      }),
    ).toEqual({ heldCents: 0, refundedCents: 0 });
  });
});

describe("paidAlongsidePointer", () => {
  const paidBy = {
    checkouts: [
      {
        id: "a",
        stripeSessionId: "cs_a",
        refundedCents: 0,
        capturedOnSeatCents: 3_000,
        paidSinceRefund: true,
      },
      {
        id: "b",
        stripeSessionId: "cs_b",
        refundedCents: 0,
        capturedOnSeatCents: 10_000,
        paidSinceRefund: true,
      },
    ],
    invoiceIds: ["in_c"],
  };

  it("holds when the checkout paid the seat and the pointer names a source that did", () => {
    expect(paidAlongsidePointer(paidBy, "a", "cs_b")).toBe(true);
    expect(paidAlongsidePointer(paidBy, "b", "cs_b")).toBe(true);
    expect(paidAlongsidePointer(paidBy, "a", "in_c")).toBe(true);
  });

  it("refuses a checkout that never paid the seat, or a pointer at anything else", () => {
    expect(paidAlongsidePointer(paidBy, "c", "cs_b")).toBe(false);
    expect(paidAlongsidePointer(paidBy, "a", "re_refund")).toBe(false);
    expect(paidAlongsidePointer(paidBy, "a", null)).toBe(false);
  });
});
