import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

import { setBookingPaymentIfNotFinal } from "./payments";

const ctx = fileScopedShopContext();

describe("a balance checkout settling on a seat that holds a deposit checkout", () => {
  it("holds the deposit and the balance together, pointing at the balance", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });

    await two.pay("balance");

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
      providerRef: two.sessionIds.balance,
    });
  });

  it("adds nothing more when the balance's paid webhook replays", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");

    await two.pay("balance");
    await two.pay("deposit");

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    });
  });

  it("records an invoice's own figure when the balance is paid by an order, not a checkout", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");

    await ctx.db.transaction((tx) =>
      setBookingPaymentIfNotFinal(tx, {
        shopId: two.shopId,
        bookingId: two.bookingId,
        status: "paid",
        amountCents: BALANCE_CENTS,
        currency: "usd",
        provider: "stripe",
        providerRef: "in_two_balance",
        operation: "order_settled",
        receiptSource: { orderId: randomUUID() },
      }),
    );

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: BALANCE_CENTS,
      providerRef: "in_two_balance",
    });
  });
});
