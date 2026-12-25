import { describe, expect, it } from "vitest";
import { refundBookingOnShopCancellation } from "@/db/money/refunds";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { setBookingPayment } from "@/test/seat-payment";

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

it("keeps the seat pointed at its balance when the deposit's refund fails", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await two.pay("balance");
  await two.refunded("deposit", DEPOSIT_CENTS);
  await two.failed("deposit", "re_two_deposit", DEPOSIT_CENTS);
  expect(await two.seat()).toMatchObject({
    status: "paid",
    amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    providerRef: two.sessionIds.balance,
  });
});

it("puts an earlier part refund back on a seat the shop has since given everything back to", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await two.refunded("deposit", 1_000);
  await refundBookingOnShopCancellation(
    ctx.db,
    { shopId: two.shopId, bookingId: two.bookingId },
    fakeCheckout({
      refundCheckoutSession: async () => ({ status: "refunded", refundId: "re_the_rest" }),
    }),
  );
  expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });

  await two.failed("deposit", "re_the_first_part", 1_000);

  expect(await two.seat()).toMatchObject({
    status: "partly_refunded",
    amountCents: 1_000,
    providerRef: two.sessionIds.deposit,
  });
});

it("puts the deposit back on a seat whose cash was handed back too, pointed at the deposit", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await two.pay("balance");
  const byHand = {
    shopId: ctx.shop.id,
    bookingId: two.bookingId,
    currency: "usd",
    provider: "stripe",
    providerRef: two.sessionIds.balance,
    method: "cash",
  } as const;
  await setBookingPayment(ctx.db, {
    ...byHand,
    status: "paid",
    amountCents: DEPOSIT_CENTS + BALANCE_CENTS + CASH_CENTS,
    handHeldCents: CASH_CENTS,
  });
  await two.refunded("deposit", DEPOSIT_CENTS);
  await two.refunded("balance", BALANCE_CENTS);
  expect(await two.seat()).toMatchObject({ alsoByHand: true, amountCents: CASH_CENTS });
  await setBookingPayment(ctx.db, { ...byHand, status: "refunded" });

  await two.failed("deposit", "re_two_deposit", DEPOSIT_CENTS);

  expect(await two.seat()).toMatchObject({
    status: "partly_refunded",
    amountCents: DEPOSIT_CENTS,
    provider: "stripe",
    providerRef: two.sessionIds.deposit,
  });
});

describe("a failed refund of one of the two charges a cancellation gave back", () => {
  it.each(["balance", "deposit"] as const)(
    "puts the %s back on the seat, and points the seat at that charge",
    async (name) => {
      const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
      await two.pay("deposit");
      await two.pay("balance");
      await refundBookingOnShopCancellation(
        ctx.db,
        { shopId: two.shopId, bookingId: two.bookingId },
        fakeCheckout({
          refundCheckoutSession: async (_account, sessionId) => ({
            status: "refunded",
            refundId: `re_${sessionId}`,
          }),
        }),
      );
      expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });

      const cents = name === "deposit" ? DEPOSIT_CENTS : BALANCE_CENTS;
      await two.failed(name, `re_${two.sessionIds[name]}`, cents);

      expect(await two.seat()).toMatchObject({
        status: "partly_refunded",
        amountCents: cents,
        providerRef: two.sessionIds[name],
      });
    },
  );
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
      handHeldCents: CASH_CENTS,
      provider: "stripe",
      providerRef: (await two.seat())?.providerRef,
      method: "cash",
    });
    await two.refunded("balance", BALANCE_CENTS);

    await two.failed("balance", "re_two_invoice", BALANCE_CENTS);

    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS + CASH_CENTS,
      handHeldCents: CASH_CENTS,
    });
  });
});
