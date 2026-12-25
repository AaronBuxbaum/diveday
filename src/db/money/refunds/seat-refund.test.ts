import { desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import { refundBookingOnCancellation, refundBookingOnShopCancellation } from "@/db/money/refunds";
import { bookingPaymentEvents, checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import type { RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  BALANCE_CENTS,
  type CheckoutName,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";
import { nextSourceToRefund } from "./seat-refund";

const ctx = fileScopedShopContext();
const CAPTURED: Record<CheckoutName, number> = { deposit: DEPOSIT_CENTS, balance: BALANCE_CENTS };

/** Stripe's own ceiling: a charge never gives back more than it took. */
function stripeHolding(
  two: SeatPaidTwice,
  answers: Partial<Record<CheckoutName, RefundCheckoutResult["status"]>> = {},
) {
  const calls: { name: CheckoutName; amountCents: number; key: string }[] = [];
  const left = { ...CAPTURED };
  const provider = fakeCheckout({
    refundCheckoutSession: async (_account, sessionId, key, amountCents) => {
      const name: CheckoutName = sessionId === two.sessionIds.deposit ? "deposit" : "balance";
      calls.push({ name, amountCents: amountCents ?? 0, key });
      const answer = answers[name];
      if (answer) return { status: answer };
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

async function newestSource(bookingId: string) {
  const [entry] = await ctx.db
    .select({
      sourceKind: bookingPaymentEvents.sourceKind,
      checkoutId: bookingPaymentEvents.checkoutId,
      sourceHeldCents: bookingPaymentEvents.sourceHeldCents,
    })
    .from(bookingPaymentEvents)
    .where(eq(bookingPaymentEvents.bookingId, bookingId))
    .orderBy(desc(bookingPaymentEvents.seq))
    .limit(1);
  return entry;
}

describe("giving back a seat one charge, or an invoice, paid", () => {
  it("records the refund against the checkout that paid", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    expect((await shopCancels(two, stripeHolding(two).provider)).status).toBe("refunded");
    expect(await newestSource(two.bookingId)).toEqual({
      sourceKind: "checkout",
      checkoutId: two.checkoutIds.deposit,
      sourceHeldCents: 0,
    });
  });

  it("starts the seat's sources again when no checkout paid what went back", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("balance");
    expect((await shopCancels(two, stripeHolding(two).provider)).status).toBe("refunded");
    expect(await newestSource(two.bookingId)).toEqual({
      sourceKind: "decision",
      checkoutId: null,
      sourceHeldCents: 0,
    });
  });

  it("keeps naming the charge when Stripe gives the refund no id", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    const provider = fakeCheckout({ refundCheckoutSession: async () => ({ status: "refunded" }) });
    expect((await shopCancels(two, provider)).status).toBe("refunded");
    expect(await getBookingPayment(ctx.db, two.shopId, two.bookingId)).toMatchObject({
      status: "refunded",
      providerRef: two.sessionIds.deposit,
    });
  });

  it("returns a lone deposit in one refund", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await ctx.db
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: 500 })
      .where(eq(checkoutsOfEitherPurpose.id, two.checkoutIds.deposit));
    const { calls, provider } = stripeHolding(two);

    expect(await shopCancels(two, provider)).toEqual({
      status: "refunded",
      amountCents: DEPOSIT_CENTS,
    });
    expect(calls.map(({ name, amountCents }) => [name, amountCents])).toEqual([
      ["deposit", DEPOSIT_CENTS],
    ]);
  });

  it("leaves a deposit whose balance an invoice took to a person", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
    await two.pay("deposit");
    await two.pay("balance");
    const { calls, provider } = stripeHolding(two);

    expect((await shopCancels(two, provider)).status).toBe("manual");
    expect(calls).toEqual([]);
  });
});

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

  it.each([
    ["not_refundable", { status: "manual", reason: "not_refundable" }],
    ["not_configured", { status: "manual", reason: "not_connected" }],
  ] as const)("hands the seat to a person when Stripe answers %s", async (answer, outcome) => {
    const two = await paidInFull();
    const { provider } = stripeHolding(two, { balance: answer });

    expect(await shopCancels(two, provider)).toEqual(outcome);
    expect(await two.seat()).toMatchObject({ status: "paid" });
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

  it.each([
    ["deposit", "balance"],
    ["balance", "deposit"],
  ] as const)(
    "returns only what is left after a dashboard refund of the %s",
    async (gone, left) => {
      const two = await paidInFull();
      await two.refunded(gone, CAPTURED[gone]);
      const { calls, provider } = stripeHolding(two);

      expect(await shopCancels(two, provider)).toEqual({
        status: "refunded",
        amountCents: CAPTURED[left],
      });
      expect(calls.map((call) => call.name)).toEqual([left]);
    },
  );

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
});

it("leaves a seat to a person when only one of its two payments can go back", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
  await two.pay("deposit");
  await two.pay("balance");
  const seat = mustExist(await two.seat(), "the seat's payment");
  const providerRef = two.sessionIds.deposit;
  expect(
    await ctx.db.transaction((tx) =>
      nextSourceToRefund(tx, { ...seat, providerRef, amountCents: DEPOSIT_CENTS }),
    ),
  ).toBeNull();
});

it("gives a one-cent remainder back on the charge that still holds it", async () => {
  const two = await paidInFull();
  await two.refunded("deposit", DEPOSIT_CENTS - 1);
  const seat = mustExist(await two.seat(), "the seat's payment");
  expect(
    await ctx.db.transaction((tx) =>
      nextSourceToRefund(tx, {
        ...seat,
        providerRef: two.sessionIds.balance,
        amountCents: BALANCE_CENTS + 1,
      }),
    ),
  ).toEqual({
    refundCents: BALANCE_CENTS,
    providerRef: two.sessionIds.balance,
    checkoutId: two.checkoutIds.balance,
    pointsNextAt: two.sessionIds.deposit,
  });
});
