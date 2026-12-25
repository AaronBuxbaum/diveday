import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { fareCheckouts, orders, paymentOperationIntents } from "@/db/schema";
import { checkoutsOfEitherPurpose } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  type CheckoutName,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { insertTip } from "@/test/tips";
import { recordStripeChargeRefund } from "./external";

const ctx = fileScopedShopContext();
const DAY_MS = 86_400_000;

function chargeRefunded(
  db: AppDb,
  charge: string,
  amountRefundedCents: number,
  { daysAgo = 0 }: { daysAgo?: number } = {},
) {
  return recordStripeChargeRefund(db, {
    stripeAccountId: "acct_two_checkouts",
    paymentIntentId: `pi_two_${charge}`,
    chargeId: `ch_two_${charge}`,
    amountRefundedCents,
    occurredAt: new Date(nowDate().getTime() - daysAgo * DAY_MS),
  });
}

const parked = (db: AppDb) =>
  db
    .select({
      orderId: paymentOperationIntents.orderId,
      checkoutId: paymentOperationIntents.checkoutId,
      note: paymentOperationIntents.errorMessage,
    })
    .from(paymentOperationIntents)
    .where(eq(paymentOperationIntents.stripeObjectId, "ch_two_balance"));

describe("a dashboard refund DiveDay cannot count yet", () => {
  it("waits for a tip still pending here, then lets it go without asking a person", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await insertTip(ctx.db, {
      shopId: two.shopId,
      bookingId: two.bookingId,
      stripeAccountId: "acct_two_checkouts",
      stripeSessionId: "cs_two_tip",
      stripePaymentIntentId: "pi_two_tip",
      amountCents: 2_000,
    });
    expect(await chargeRefunded(ctx.db, "tip", 2_000)).toEqual({ status: "deferred" });
    expect(await chargeRefunded(ctx.db, "tip", 2_000, { daysAgo: 3 })).toEqual({
      status: "not_found",
    });
    expect(
      await ctx.db
        .select()
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.stripeObjectId, "ch_two_tip")),
    ).toEqual([]);
  });

  it("waits two days for an invoice whose payment has not arrived, then asks a person", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await ctx.db
      .update(orders)
      .set({ stripePaymentIntentId: "pi_two_balance" })
      .where(eq(orders.id, two.checkoutIds.balance));
    expect(await chargeRefunded(ctx.db, "balance", 1_000, { daysAgo: 1 })).toEqual({
      status: "deferred",
    });
    expect(await parked(ctx.db)).toEqual([]);
    expect(await chargeRefunded(ctx.db, "balance", 1_000, { daysAgo: 2 })).toEqual({
      status: "parked",
    });
    expect(await parked(ctx.db)).toEqual([
      { orderId: two.checkoutIds.balance, checkoutId: null, note: "unrecorded_refund:1000" },
    ]);
  });

  it("has nothing to take back from a voided invoice", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await ctx.db
      .update(orders)
      .set({ stripePaymentIntentId: "pi_two_balance", status: "void", voidedAt: nowDate() })
      .where(eq(orders.id, two.checkoutIds.balance));
    expect(await chargeRefunded(ctx.db, "balance", 1_000, { daysAgo: 3 })).toEqual({
      status: "not_found",
    });
    expect(await parked(ctx.db)).toEqual([]);
  });

  it.each([
    ["invoice", (two: SeatPaidTwice) => ({ orderId: two.checkoutIds.balance })],
    ["checkout", (two: SeatPaidTwice) => ({ bookingId: two.bookingId })],
  ] as const)("waits while DiveDay's own refund of the %s is at Stripe", async (paidBy, target) => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, paidBy);
    await two.pay("deposit");
    await two.pay("balance");
    const own = await startPaymentOperation(ctx.db, {
      shopId: two.shopId,
      kind: "refund",
      ...target(two),
    });
    expect(await chargeRefunded(ctx.db, "balance", 1_000)).toEqual({ status: "deferred" });
    expect(await two.refundedOn("balance")).toBe(0);
    await ctx.db
      .update(paymentOperationIntents)
      .set({ status: "succeeded" })
      .where(eq(paymentOperationIntents.id, own.id));
    expect((await chargeRefunded(ctx.db, "balance", 1_000)).status).toBe(
      paidBy === "invoice" ? "order_refunded" : "checkout_refunded",
    );
    expect(await two.refundedOn("balance")).toBe(1_000);
  });
});

describe("a dashboard refund of a checkout", () => {
  const set = (
    two: SeatPaidTwice,
    name: CheckoutName,
    change: Partial<typeof checkoutsOfEitherPurpose.$inferInsert>,
  ) =>
    ctx.db
      .update(checkoutsOfEitherPurpose)
      .set(change)
      .where(eq(checkoutsOfEitherPurpose.id, two.checkoutIds[name]));

  it("counts up to the asked total when Stripe never said what it settled at", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await set(two, "deposit", { settledTotalCents: null });
    expect(await chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS + 500)).toEqual({
      status: "checkout_refunded",
    });
    expect(await two.refundedOn("deposit")).toBe(DEPOSIT_CENTS);
    expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
  });

  it("finds nothing on a checkout that expired unpaid", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await set(two, "balance", { status: "expired" });
    expect(await chargeRefunded(ctx.db, "balance", 1_000, { daysAgo: 3 })).toEqual({
      status: "not_found",
    });
    expect(await two.refundedOn("balance")).toBe(0);
    expect(await parked(ctx.db)).toEqual([]);
  });

  it("counts money paid after closing up to what came in, and only once", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await set(two, "balance", {
      status: "expired",
      paidAfterCloseAt: nowDate(),
      paidAfterCloseCents: BALANCE_CENTS,
    });
    const own = await startPaymentOperation(ctx.db, {
      shopId: two.shopId,
      kind: "refund",
      checkoutId: two.checkoutIds.balance,
    });
    expect(await chargeRefunded(ctx.db, "balance", BALANCE_CENTS)).toEqual({ status: "deferred" });
    await ctx.db
      .update(paymentOperationIntents)
      .set({ status: "failed" })
      .where(eq(paymentOperationIntents.id, own.id));
    expect(await chargeRefunded(ctx.db, "balance", BALANCE_CENTS + 1)).toEqual({
      status: "checkout_refunded",
    });
    expect(await chargeRefunded(ctx.db, "balance", BALANCE_CENTS + 1)).toEqual({
      status: "already_recorded",
    });
    const [after] = await ctx.db
      .select({ refundedCents: fareCheckouts.refundedCents })
      .from(fareCheckouts)
      .where(eq(fareCheckouts.id, two.checkoutIds.balance));
    expect(after?.refundedCents).toBe(BALANCE_CENTS);
  });
});
