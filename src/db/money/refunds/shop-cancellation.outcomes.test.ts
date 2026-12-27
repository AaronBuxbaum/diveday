import "@/test/harness";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { setTripStatus } from "@/db/trips/trips";
import { grantTripCredit, redeemTripCredit } from "@/features/money/trip-credit";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { countQueries } from "@/test/query-count";
import { callOffThenQueue, callOffThenRefund } from "@/test/refund-after-cancel";
import { openMoneyWorld } from "@/test/seat-money-world";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingOnShopCancellation,
  type ShopCancellationRefundOutcome,
  shopCancellationPaymentStory,
} from "./shop-cancellation";

const ctx = fileScopedShopContext();

const refundCheckoutSession = vi.fn(async () => ({ status: "failed" as const }));
const card = fakeCheckout({ refundCheckoutSession });

type Seat = { shopId: string; bookingId: string };
const WAYS = [
  ["staff who may refund", (seat: Seat) => callOffThenRefund(ctx.db, seat, card)],
  ["staff who may not", (seat: Seat) => callOffThenQueue(ctx.db, seat)],
] as const;

describe.each(WAYS)("a trip called off by %s", (_who, callOff) => {
  it("gives trip credit back as credit, however often it is asked", async () => {
    const { shop, booking, grant, redeem } = await tripCreditTestFixture(ctx.db, ctx.shop);
    await grantTripCredit(ctx.db, grant);
    await redeemTripCredit(ctx.db, redeem);
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.id, booking.id)));
    const seat = { shopId: shop.id, bookingId: booking.id };
    for (const _pass of ["first", "resumed"]) {
      advanceClock();
      expect(await callOff(seat)).toEqual({ status: "credit_returned" });
    }
    expect(await getBookingPayment(ctx.db, shop.id, booking.id)).toMatchObject({
      status: "unpaid",
      provider: "trip_credit_returned",
    });
    expect(refundCheckoutSession).not.toHaveBeenCalled();
  });

  it("gives package dives back, and says so again on a resumed pass", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "covers the seat" });
    const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
    await setTripStatus(ctx.db, { ...world, status: "cancelled" });
    for (const _pass of ["first", "resumed"]) {
      advanceClock();
      expect(await callOff(seat)).toEqual({ status: "dive_returned" });
      expect((await world.books(ctx.db)).seats.ana).toMatchObject({
        divesSpent: 0,
        status: "unpaid",
      });
    }
    expect(refundCheckoutSession).not.toHaveBeenCalled();
  });

  it("owes nothing on a seat nobody paid for", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    expect(await callOff({ shopId: world.shopId, bookingId: world.seatIds.ana })).toEqual({
      status: "unpaid",
    });
  });
});

it.each([
  ["refund", (seat: Seat) => refundBookingOnShopCancellation(ctx.db, seat, card)],
  ["queue", (seat: Seat) => queueBookingRefundOnShopCancellation(ctx.db, seat)],
] as const)("the %s leaves a seat its dives once its trip is back on", async (_name, giveBack) => {
  const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "covers the seat" });
  const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
  const before = (await world.books(ctx.db)).seats.ana;
  expect(before?.divesSpent).toBeGreaterThan(0);
  expect(await giveBack(seat)).toEqual({ status: "not_owed" });
  expect((await world.books(ctx.db)).seats.ana).toEqual(before);
});

it("queues a refund only once it holds the seat, and never waits on it for long", async () => {
  const own = await seededShopContext();
  const world = await openMoneyWorld(own, { seats: ["ana"] });
  const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
  await setTripStatus(own.db, { ...world, status: "cancelled" });
  const log = countQueries(own.db);

  expect(await queueBookingRefundOnShopCancellation(log.db, seat)).toEqual({ status: "unpaid" });

  const [bound, held, asked] = log.statements.filter((sent) => !/^(begin|savepoint)/i.test(sent));
  expect(bound).toMatch(/^set local lock_timeout/);
  expect(held).toMatch(/from "bookings" .* for update$/);
  expect(asked).toMatch(/"status"/);
  expect(asked).not.toMatch(/for update/);
});

it("leaves a package mark with no dives behind it to a person", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
  await setSeatSource(ctx.db, {
    ...seat,
    status: "paid",
    currency: "usd",
    provider: "dive_package",
    source: { from: "dive_package" },
  });
  expect(await callOffThenRefund(ctx.db, seat, card)).toEqual({
    status: "manual",
    reason: "not_stripe",
  });
});

it.each<[ShopCancellationRefundOutcome, ReturnType<typeof shopCancellationPaymentStory>]>([
  [{ status: "credit_returned" }, "credit_returned"],
  [{ status: "unpaid" }, "none"],
  [{ status: "not_owed" }, "none"],
  [{ status: "dive_returned" }, "none"],
  [{ status: "refunded", amountCents: 1 }, "refunded"],
  [{ status: "already_refunded" }, "refunded"],
  [{ status: "queued" }, "refund_owed"],
  [{ status: "manual", reason: "not_stripe" }, "refund_owed"],
  [{ status: "in_progress" }, "refund_owed"],
  [{ status: "needs_reconciliation" }, "refund_owed"],
  [{ status: "failed" }, "refund_owed"],
])("tells the diver, for %o: %s", (outcome, story) => {
  expect(shopCancellationPaymentStory(outcome)).toBe(story);
});
