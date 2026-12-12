import { describe, expect, it } from "vitest";
import { setBookingPayment } from "@/db/money/payments";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();
const CASH_CENTS = 500;

describe("a failed refund on a seat paid by a deposit checkout and a balance checkout", () => {
  it("puts back only the balance when the deposit's refund stands", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("deposit", DEPOSIT_CENTS);
    await two.refunded("balance", BALANCE_CENTS);

    await two.failed("balance", "re_two_balance", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: BALANCE_CENTS,
    });
  });

  it("puts back the deposit onto the seat when the deposit's refund fails", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("balance", BALANCE_CENTS);
    await two.refunded("deposit", DEPOSIT_CENTS);

    await two.failed("deposit", "re_two_deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: DEPOSIT_CENTS,
    });
  });

  it("puts the seat back to paid in full when every refund it had fails", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("deposit", DEPOSIT_CENTS);
    await two.refunded("balance", BALANCE_CENTS);
    await two.failed("balance", "re_two_balance", BALANCE_CENTS);

    await two.failed("deposit", "re_two_deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    });
  });
});

describe("a failed refund on a seat whose balance an order invoice paid", () => {
  it("keeps the seat partly refunded while even a cent of the deposit's refund stands", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("deposit", 1);
    await two.refunded("balance", BALANCE_CENTS);

    await two.failed("balance", "re_two_invoice", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: DEPOSIT_CENTS - 1 + BALANCE_CENTS,
    });
  });

  it("puts the deposit and the balance back on the seat", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("balance", BALANCE_CENTS);

    await two.failed("balance", "re_two_invoice", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    });
  });

  it("keeps cash taken on the seat when the invoice's refund fails", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: two.bookingId,
      status: "paid",
      currency: "usd",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS + CASH_CENTS,
      manualHeldCents: CASH_CENTS,
      provider: "mixed",
      providerRef: null,
      method: "cash",
    });
    await two.refunded("balance", BALANCE_CENTS);

    await two.failed("balance", "re_two_invoice", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS + CASH_CENTS,
      manualHeldCents: CASH_CENTS,
    });
  });
});
