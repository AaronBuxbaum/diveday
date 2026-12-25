import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { paymentOperationIntents } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";
import { claimBookingRefund } from "./refund-claim";

const ctx = fileScopedShopContext();

it("finds no seat for another shop, and starts no refund of it", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  expect(
    await claimBookingRefund(ctx.db, { shopId: randomUUID(), bookingId: two.bookingId }, () =>
      Promise.reject(new Error("decided on a seat it cannot see")),
    ),
  ).toEqual({ status: "not_found" });
  expect(
    await ctx.db
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.bookingId, two.bookingId)),
  ).toEqual([]);
});

it("refuses a second refund of a seat whose first one has just gone to Stripe", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  const { shopId, bookingId } = two;
  const first = await startPaymentOperation(ctx.db, { shopId, bookingId, kind: "refund" });
  await ctx.db
    .update(paymentOperationIntents)
    .set({ startedAt: nowDate() })
    .where(eq(paymentOperationIntents.id, first.id));
  expect(
    await claimBookingRefund(ctx.db, { shopId, bookingId }, async () => ({
      proceed: true,
      plan: {
        refundCents: DEPOSIT_CENTS,
        providerRef: two.sessionIds.deposit,
        checkoutId: two.checkoutIds.deposit,
        pointsNextAt: null,
        stripeAccountId: "acct_two_checkouts",
        currency: "usd",
      },
    })),
  ).toEqual({ status: "in_progress" });
});
