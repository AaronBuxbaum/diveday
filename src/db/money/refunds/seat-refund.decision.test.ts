import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { setShopStripeAccountStatus } from "@/db/money/stripe-accounts";
import { shopStripeAccounts } from "@/db/schema";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { countingShopContext } from "@/test/query-count";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";
import { refundSeat, sendBackToCard } from "./seat-refund";

const ctx = fileScopedShopContext();

async function deposit() {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  return { two, payment: mustExist(await two.seat(), "the seat's payment") };
}

it("plans the reversal of the charge that paid the seat, in the seat's own currency", async () => {
  const { two, payment } = await deposit();
  expect(await ctx.db.transaction((tx) => sendBackToCard(tx, payment))).toEqual({
    proceed: true,
    plan: {
      refundCents: DEPOSIT_CENTS,
      providerRef: two.sessionIds.deposit,
      checkoutId: two.checkoutIds.deposit,
      pointsNextAt: null,
      stripeAccountId: "acct_two_checkouts",
      currency: "usd",
    },
  });
});

it.each([
  ["money taken by hand", { provider: null }, "not_stripe"],
  ["a card seat that also holds money taken by hand", { alsoByHand: true }, "not_stripe"],
  ["a card payment that names no charge", { providerRef: null }, "not_stripe"],
  ["a card payment of nothing", { amountCents: 0 }, "not_refundable"],
  ["a card payment of an unknown amount", { amountCents: null }, "not_refundable"],
] as const)("leaves %s to a person", async (_paid, change, reason) => {
  const { payment } = await deposit();
  expect(await ctx.db.transaction((tx) => sendBackToCard(tx, { ...payment, ...change }))).toEqual({
    proceed: false,
    outcome: { status: "manual", reason },
  });
});

it.each([
  [
    "disconnected Stripe",
    () => ctx.db.delete(shopStripeAccounts).where(eq(shopStripeAccounts.shopId, ctx.shop.id)),
  ],
  [
    "cannot take payments",
    () =>
      setShopStripeAccountStatus(ctx.db, "acct_two_checkouts", {
        chargesEnabled: false,
        payoutsEnabled: false,
        detailsSubmitted: true,
      }),
  ],
])("leaves the seat to a person once the shop %s", async (_why, change) => {
  const { payment } = await deposit();
  await change();
  expect(await ctx.db.transaction((tx) => sendBackToCard(tx, payment))).toEqual({
    proceed: false,
    outcome: { status: "manual", reason: "not_connected" },
  });
});

const entry = { note: "Refunded", operation: "cancellation_refund" } as const;

it("fails for a seat of another shop before it asks what is owed", async () => {
  const { two } = await deposit();
  const refund = refundSeat(
    ctx.db,
    { shopId: randomUUID(), bookingId: two.bookingId },
    () => Promise.reject(new Error("decided on a seat it cannot see")),
    entry,
    fakeCheckout(),
  );
  expect(await refund).toEqual({ status: "failed" });
  expect(await two.seat()).toMatchObject({ status: "deposit_paid" });
});

async function locksAndWritesOf(name: "deposit" | "balance", balanceBy: "checkout" | "invoice") {
  const counting = await countingShopContext();
  const two = await seatPaidByTwoCheckouts(counting.uncounted, counting.shop.id, balanceBy);
  await two.pay(name);
  const provider = fakeCheckout({
    refundCheckoutSession: async () => {
      counting.reset();
      return { status: "refunded", refundId: "re_locked" };
    },
  });
  const outcome = await refundSeat(
    counting.db,
    { shopId: two.shopId, bookingId: two.bookingId },
    async (tx, payment) => sendBackToCard(tx, mustExist(payment, "the seat's payment")),
    entry,
    provider,
  );
  expect(outcome.status).toBe("refunded");
  return counting.statements.flatMap((sql) => {
    if (/from "bookings".* for (no key )?update/s.test(sql)) return ["lock the seat"];
    if (/from "booking_checkouts".* for (no key )?update/s.test(sql)) return ["lock the checkout"];
    return sql.startsWith('insert into "booking_payment_events"') ? ["write the refund"] : [];
  });
}

it("locks the seat and then the checkout before it writes the refund down", async () => {
  const steps = await locksAndWritesOf("deposit", "checkout");
  expect(steps.slice(0, 2)).toEqual(["lock the seat", "lock the checkout"]);
  expect(steps).toContain("write the refund");
});

it("locks no checkout for a seat an invoice paid", async () => {
  const steps = await locksAndWritesOf("balance", "invoice");
  expect(steps).not.toContain("lock the checkout");
  expect(steps).toContain("write the refund");
});
