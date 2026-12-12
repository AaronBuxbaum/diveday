import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();

describe("an order invoice settled before the deposit checkout", () => {
  it("holds both when the invoice is paid first and the deposit checkout completes after", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("balance");
    await two.pay("deposit");
    expect((await two.seat())?.amountCents).toBe(DEPOSIT_CENTS + BALANCE_CENTS);
  });
  it("deposit refunded in full after invoice paid keeps the invoice money", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("deposit", DEPOSIT_CENTS);
    expect(await two.seat()).toMatchObject({ amountCents: BALANCE_CENTS });
  });
});
