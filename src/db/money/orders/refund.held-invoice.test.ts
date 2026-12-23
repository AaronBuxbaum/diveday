import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  hasUndrawnSettlementHold,
  markReconciliationHoldHandled,
  REFUND_FAILURE_ATTRIBUTION,
  SETTLEMENT_AFTER_FINAL_STATE,
  SETTLEMENT_ON_CANCELLED_SEAT,
  SETTLEMENT_SOURCE_MISMATCH,
} from "@/db/money/payment-operations";
import { heldOnOtherSources } from "@/db/money/seat-checkouts";
import { paymentOperationIntents } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  BALANCE_CENTS,
  type BalanceSource,
  DEPOSIT_CENTS,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const OTHER_SHOP = "99999999-8888-4777-8666-555555555555";

async function balanceHeldOnARefundedSeat(by: BalanceSource) {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, by);
  await two.pay("deposit");
  await two.refunded("deposit", DEPOSIT_CENTS);
  await two.pay("balance");
  const source =
    by === "invoice"
      ? { orderId: two.checkoutIds.balance }
      : { checkoutId: two.checkoutIds.balance };
  const holds = () =>
    ctx.db
      .select()
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.stripeObjectId, two.sessionIds.balance),
          eq(paymentOperationIntents.kind, "refund"),
        ),
      );
  const [hold] = await holds();
  if (!hold) throw new Error("the late payment was not held");
  return { two, source, hold, holds };
}

describe("a late invoice payment held for a person", () => {
  it("stays off the refunded seat when part of it is refunded from the dashboard", async () => {
    const { two, holds } = await balanceHeldOnARefundedSeat("invoice");
    await two.refunded("balance", 2_000);
    expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
    expect(await holds()).toMatchObject([{ status: "started", amountCents: BALANCE_CENTS }]);
  });

  it("stays off the refunded seat when that part refund then fails", async () => {
    const { two, holds } = await balanceHeldOnARefundedSeat("invoice");
    await two.refunded("balance", 2_000);
    await two.failed("balance", "re_late_part", 2_000);
    expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
    expect(await holds()).toMatchObject([{ status: "started", amountCents: BALANCE_CENTS }]);
  });

  it("is not counted as the seat's by another payment either, until someone handles it", async () => {
    const { two, hold } = await balanceHeldOnARefundedSeat("invoice");
    const besideTheDeposit = () =>
      heldOnOtherSources(ctx.db, two.shopId, two.bookingId, {
        checkoutId: two.checkoutIds.deposit,
      });
    expect(await besideTheDeposit()).toEqual({ heldCents: 0, refundedCents: 0 });
    await markReconciliationHoldHandled(ctx.db, {
      shopId: two.shopId,
      holdId: hold.id,
      actorPersonId: await seededStaffPersonId(ctx.db, two.shopId, SEEDED_OWNER_EMAIL),
    });
    expect(await besideTheDeposit()).toEqual({ heldCents: BALANCE_CENTS, refundedCents: 0 });
  });
});

describe.each(["invoice", "checkout"] as const)("a hold still carrying a late %s", (by) => {
  const mark = (id: string, change: Partial<typeof paymentOperationIntents.$inferInsert>) =>
    ctx.db.update(paymentOperationIntents).set(change).where(eq(paymentOperationIntents.id, id));

  it("is found for its own shop and its own payment only", async () => {
    const { two, source } = await balanceHeldOnARefundedSeat(by);
    expect(await hasUndrawnSettlementHold(ctx.db, two.shopId, source)).toBe(true);
    expect(await hasUndrawnSettlementHold(ctx.db, OTHER_SHOP, source)).toBe(false);
    expect(
      await hasUndrawnSettlementHold(ctx.db, two.shopId, { checkoutId: two.checkoutIds.deposit }),
    ).toBe(false);
  });

  it.each(["succeeded", "failed"] as const)("is gone once it is %s", async (status) => {
    const { two, source, hold } = await balanceHeldOnARefundedSeat(by);
    await mark(hold.id, { status });
    expect(await hasUndrawnSettlementHold(ctx.db, two.shopId, source)).toBe(false);
  });

  it.each([
    [SETTLEMENT_SOURCE_MISMATCH, true],
    [SETTLEMENT_AFTER_FINAL_STATE, true],
    [SETTLEMENT_ON_CANCELLED_SEAT, false],
    [REFUND_FAILURE_ATTRIBUTION, false],
    [null, false],
  ])("reads a %s operation as a hold: %s", async (errorMessage, held) => {
    const { two, source, hold } = await balanceHeldOnARefundedSeat(by);
    await mark(hold.id, { errorMessage });
    expect(await hasUndrawnSettlementHold(ctx.db, two.shopId, source)).toBe(held);
  });
});
