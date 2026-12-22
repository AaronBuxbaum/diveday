import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { refundBookingOnCancellation, refundBookingOnShopCancellation } from "@/db/money/refunds";
import { checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import type { RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  BALANCE_CENTS,
  type CheckoutName,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();
const CAPTURED: Record<CheckoutName, number> = { deposit: DEPOSIT_CENTS, balance: BALANCE_CENTS };

/** Stripe's own ceiling: a charge never gives back more than it took. */
function stripeHolding(two: SeatPaidTwice, answers: Partial<Record<CheckoutName, string>> = {}) {
  const calls: { name: CheckoutName; amountCents: number; key: string }[] = [];
  const left = { ...CAPTURED };
  const provider = fakeCheckout({
    refundCheckoutSession: async (_account, sessionId, key, amountCents) => {
      const name: CheckoutName = sessionId === two.sessionIds.deposit ? "deposit" : "balance";
      calls.push({ name, amountCents: amountCents ?? 0, key });
      const answer = answers[name];
      if (answer) return { status: answer } as RefundCheckoutResult;
      if ((amountCents ?? 0) > left[name]) return { status: "not_refundable" };
      left[name] -= amountCents ?? 0;
      return { status: "refunded", refundId: `re_two_${name}` };
    },
  });
  return { calls, provider };
}

async function paidInFull() {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await two.pay("balance");
  return two;
}

const shopCancels = (two: SeatPaidTwice, provider: ReturnType<typeof fakeCheckout>) =>
  refundBookingOnShopCancellation(
    ctx.db,
    { shopId: two.shopId, bookingId: two.bookingId },
    provider,
  );

describe("giving back a seat paid by a deposit checkout and a balance checkout", () => {
  it("returns each charge its own money when the shop calls the trip off", async () => {
    const two = await paidInFull();
    const { calls, provider } = stripeHolding(two);

    expect(await shopCancels(two, provider)).toEqual({
      status: "refunded",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    });

    expect(calls.map(({ name, amountCents }) => [name, amountCents])).toEqual([
      ["balance", BALANCE_CENTS],
      ["deposit", DEPOSIT_CENTS],
    ]);
    expect(new Set(calls.map((call) => call.key)).size).toBe(2);
    expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
    expect(await two.refundedOn("balance")).toBe(BALANCE_CENTS);
    expect(await two.refundedOn("deposit")).toBe(DEPOSIT_CENTS);
    expect(await two.ledgerOf("balance")).toBe(0);
    expect(await two.ledgerOf("deposit")).toBe(0);
  });

  it("returns both charges when the diver cancels inside the window", async () => {
    const two = await paidInFull();
    await ctx.db.update(tripsWithDeleted).set({ cancellationWindowHours: 48 });
    const { calls, provider } = stripeHolding(two);

    expect(
      await refundBookingOnCancellation(
        ctx.db,
        { shopId: two.shopId, bookingId: two.bookingId, now: new Date("2031-07-01T12:00:00Z") },
        provider,
      ),
    ).toEqual({ status: "refunded", amountCents: DEPOSIT_CENTS + BALANCE_CENTS });
    expect(calls).toHaveLength(2);
  });

  it("keeps the deposit on the seat when its refund fails, and a retry takes only that", async () => {
    const two = await paidInFull();
    const first = stripeHolding(two, { deposit: "failed" });

    expect(await shopCancels(two, first.provider)).toEqual({ status: "failed" });
    expect(await two.seat()).toMatchObject({
      status: "partly_refunded",
      amountCents: DEPOSIT_CENTS,
      providerRef: two.sessionIds.deposit,
    });

    const retry = stripeHolding(two);
    expect(await shopCancels(two, retry.provider)).toEqual({
      status: "refunded",
      amountCents: DEPOSIT_CENTS,
    });
    expect(retry.calls.map(({ name, amountCents }) => [name, amountCents])).toEqual([
      ["deposit", DEPOSIT_CENTS],
    ]);
  });

  it("moves nothing when the first refund fails", async () => {
    const two = await paidInFull();
    const { calls, provider } = stripeHolding(two, { balance: "failed" });

    expect(await shopCancels(two, provider)).toEqual({ status: "failed" });

    expect(calls).toHaveLength(1);
    expect(await two.seat()).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CENTS + BALANCE_CENTS,
    });
  });

  it("asks Stripe for nothing more after a refund it never answered", async () => {
    const two = await paidInFull();
    const first = stripeHolding(two, { deposit: "unanswered" });
    expect(await shopCancels(two, first.provider)).toEqual({ status: "needs_reconciliation" });

    const again = stripeHolding(two);
    expect((await shopCancels(two, again.provider)).status).toMatch(
      /^(in_progress|needs_reconciliation)$/,
    );
    expect(again.calls).toEqual([]);
  });

  it("returns only what is left after a dashboard refund of the deposit", async () => {
    const two = await paidInFull();
    await two.refunded("deposit", DEPOSIT_CENTS);
    const { calls, provider } = stripeHolding(two);

    expect(await shopCancels(two, provider)).toEqual({
      status: "refunded",
      amountCents: BALANCE_CENTS,
    });
    expect(calls.map((call) => call.name)).toEqual(["balance"]);
  });

  it("leaves it to a person when the two charges do not add up to the seat", async () => {
    const two = await paidInFull();
    await ctx.db
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: 500 })
      .where(eq(checkoutsOfEitherPurpose.id, two.checkoutIds.deposit));
    const { calls, provider } = stripeHolding(two);

    expect(await shopCancels(two, provider)).toEqual({
      status: "manual",
      reason: "not_refundable",
    });
    expect(calls).toEqual([]);
  });

  it("counts Stripe's own report of both refunds once", async () => {
    const two = await paidInFull();
    await shopCancels(two, stripeHolding(two).provider);

    await two.refunded("balance", BALANCE_CENTS);
    await two.refunded("deposit", DEPOSIT_CENTS);

    expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
    expect(await two.refundedOn("balance")).toBe(BALANCE_CENTS);
  });

  it.each(["balance", "deposit"] as const)(
    "puts the %s back on the seat when Stripe later says its refund failed",
    async (name) => {
      const two = await paidInFull();
      await shopCancels(two, stripeHolding(two).provider);

      await two.failed(name, `re_two_${name}`, CAPTURED[name]);

      expect(await two.seat()).toMatchObject({
        status: "partly_refunded",
        amountCents: CAPTURED[name],
        providerRef: two.sessionIds[name],
      });
    },
  );
});
