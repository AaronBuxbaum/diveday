import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SETTLEMENT_SOURCE_MISMATCH } from "@/db/money/payment-operations";
import { setBookingPayment } from "@/db/money/payments";
import { paymentOperationIntents } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();

async function heldAsMismatch(two: SeatPaidTwice) {
  return ctx.db
    .select({ amountCents: paymentOperationIntents.amountCents })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.bookingId, two.bookingId),
        eq(paymentOperationIntents.errorMessage, SETTLEMENT_SOURCE_MISMATCH),
      ),
    );
}

describe("an order invoice settled before the deposit checkout", () => {
  it("holds both when the invoice is paid first and the deposit checkout completes after", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("balance");
    await two.pay("deposit");
    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    });
    expect(await heldAsMismatch(two)).toEqual([]);
  });

  it("deposit refunded in full after invoice paid keeps the invoice money", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");
    await two.refunded("deposit", DEPOSIT_CENTS);
    expect(await two.seat()).toMatchObject({ amountCents: BALANCE_CENTS });
  });

  it("parks a deposit that lands after the invoice was partly refunded, for staff to match", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("balance");
    await two.refunded("balance", 2_000);
    await two.pay("deposit");
    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: BALANCE_CENTS - 2_000,
    });
    expect(await heldAsMismatch(two)).toEqual([{ amountCents: DEPOSIT_CENTS }]);
  });
});

describe("a second checkout on a seat paid partly in cash", () => {
  it("parks the new checkout's money rather than folding it into the mixed seat", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await setBookingPayment(ctx.db, {
      shopId: two.shopId,
      bookingId: two.bookingId,
      status: "deposit_paid",
      amountCents: DEPOSIT_CENTS + 1_000,
      manualHeldCents: 1_000,
      method: "cash",
      currency: "usd",
      provider: "mixed",
      providerRef: two.sessionIds.deposit,
    });
    await two.pay("balance");
    expect(await two.seat()).toMatchObject({
      status: "deposit_paid",
      provider: "mixed",
      amountCents: DEPOSIT_CENTS + 1_000,
    });
    expect(await heldAsMismatch(two)).toEqual([{ amountCents: BALANCE_CENTS }]);
  });
});
