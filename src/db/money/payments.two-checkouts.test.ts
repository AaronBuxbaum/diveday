import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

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

  it("holds the deposit too when the balance is paid by an order invoice", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");

    await two.pay("balance");

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
      providerRef: two.sessionIds.balance,
    });
  });

  it("keeps the deposit when the balance's invoice is refunded in full", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");

    await two.refunded("balance", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: DEPOSIT_CENTS,
    });
  });

  it("takes a dashboard refund of the deposit off a seat the invoice settled", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");

    await two.refunded("deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: BALANCE_CENTS,
      providerRef: two.sessionIds.balance,
    });
  });
});
