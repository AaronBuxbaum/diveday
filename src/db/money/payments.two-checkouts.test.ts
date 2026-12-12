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
});
