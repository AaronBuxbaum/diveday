import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { refundBookingOnShopCancellation } from "@/db/money/refunds";
import { bookings, paymentOperationIntents } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  BALANCE_CENTS,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();

const callOff = async (two: SeatPaidTwice, refundId: string) => {
  const calls: [string, number | undefined][] = [];
  const outcome = await refundBookingOnShopCancellation(
    ctx.db,
    { shopId: two.shopId, bookingId: two.bookingId },
    fakeCheckout({
      refundCheckoutSession: async (_account, sessionId, _key, cents) => {
        calls.push([sessionId, cents]);
        return { status: "refunded", refundId };
      },
    }),
  );
  return { outcome, calls };
};

it.each([
  ["the first part, then the rest", ["re_part", "re_rest"]],
  ["the rest, then the first part", ["re_rest", "re_part"]],
])("holds the whole deposit again when both refunds fail: %s", async (_why, order) => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await two.refunded("deposit", 1_000);
  await callOff(two, "re_rest");
  for (const id of order)
    await two.failed("deposit", id, id === "re_part" ? 1_000 : DEPOSIT_CENTS - 1_000);
  expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  expect(await two.refundedOn("deposit")).toBe(0);
});

it("a retry gives back only the part that bounced, once", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  await two.refunded("deposit", 1_000);
  await callOff(two, "re_rest");
  await two.failed("deposit", "re_part", 1_000);
  await two.failed("deposit", "re_part", 1_000);
  const retry = await callOff(two, "re_again");
  expect(retry.calls).toEqual([[two.sessionIds.deposit, 1_000]]);
  expect(await two.seat()).toMatchObject({ status: "refunded", amountCents: 0 });
});

it("a deposit refund that bounces beside a refunded invoice can be sent again", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, "invoice");
  await two.pay("deposit");
  await two.pay("balance");
  await two.refunded("deposit", DEPOSIT_CENTS);
  await two.refunded("balance", BALANCE_CENTS);
  expect(await two.seat()).toMatchObject({ status: "refunded" });
  await two.failed("deposit", "re_dep", DEPOSIT_CENTS);
  expect(await two.seat()).toMatchObject({ amountCents: DEPOSIT_CENTS });
  const retry = await callOff(two, "re_again");
  expect(retry.calls).toEqual([[two.sessionIds.deposit, DEPOSIT_CENTS]]);
});

it.each([
  ["cancelled", 5_000],
  ["booked", 7_000],
] as const)(
  "counts a late payment held for a %s seat once when a part refund of it fails",
  async (status, held) => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    await callOff(two, "re_rest");
    if (status === "cancelled")
      await ctx.db.update(bookings).set({ status }).where(eq(bookings.id, two.bookingId));
    await two.pay("balance");
    await two.refunded("balance", 2_000);
    await two.failed("balance", "re_late_part", 2_000);
    const holds = await ctx.db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.checkoutId, two.checkoutIds.balance));
    expect(holds).toMatchObject([{ status: "started", amountCents: held }]);
    const onSeat = (await two.seat())?.amountCents ?? 0;
    expect((holds[0]?.amountCents ?? 0) + onSeat).toBe(BALANCE_CENTS);
  },
);
