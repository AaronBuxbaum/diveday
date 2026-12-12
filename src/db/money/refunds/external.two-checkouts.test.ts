import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();

describe("a dashboard refund of one of two checkouts that paid a seat", () => {
  it("takes the deposit's refund off the seat the balance now points at", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");

    await two.refunded("deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: BALANCE_CENTS,
      providerRef: two.sessionIds.balance,
    });
  });

  it("leaves the deposit on the seat when only the balance is refunded", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");

    await two.refunded("balance", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: DEPOSIT_CENTS,
    });
  });

  it("records nothing held once both are refunded", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");

    await two.refunded("deposit", DEPOSIT_CENTS);
    await two.refunded("balance", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
  });
});
