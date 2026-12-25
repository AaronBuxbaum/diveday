import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  capRefundsToSeats,
  checkoutChargedCents,
  countRefundToSeat,
  heldForSeatByCheckout,
  seatShare,
  shareNotReturnedToSeat,
  sharesNotReturnedToSeats,
} from "@/db/money/checkout-shares";
import { checkoutContextFor } from "@/db/money/checkouts.test-support";
import {
  payPartyDeposit,
  SEAT_DEPOSIT_CENTS,
} from "@/db/money/refunds/shared-deposit.test-support";
import {
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  fareCheckouts,
} from "@/db/schema";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { countQueries } from "@/test/query-count";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000000";

it("holds a checkout's money only for the seat and the shop it was paid for", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  const { deposit } = two.checkoutIds;

  expect(
    await heldForSeatByCheckout(ctx.db, {
      shopId: two.shopId,
      bookingId: two.bookingId,
      checkoutId: deposit,
    }),
  ).toBe(DEPOSIT_CENTS);
  expect(
    await heldForSeatByCheckout(ctx.db, {
      shopId: two.shopId,
      bookingId: NOBODY,
      checkoutId: deposit,
    }),
  ).toBe(0);
  expect(
    await heldForSeatByCheckout(ctx.db, {
      shopId: NOBODY,
      bookingId: two.bookingId,
      checkoutId: deposit,
    }),
  ).toBe(0);
});

it("reads a seat's share of a charge in SQL as a whole number of cents", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  const rows = await ctx.db
    .select({ cents: seatShare(checkoutChargedCents) })
    .from(fareCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      eq(checkoutBookingsOfEitherPurpose.checkoutId, fareCheckouts.id),
    )
    .where(eq(fareCheckouts.id, two.checkoutIds.deposit));
  expect(rows).toEqual([{ cents: DEPOSIT_CENTS }]);
});

it("keeps a seat's returned share apart from what the shared checkout still holds", async () => {
  const party = await checkoutContextFor(ctx)();
  const shopId = party.shop.id;
  const [pat, sam] = party.bookingIds;
  const checkoutId = await payPartyDeposit(ctx.db, {
    shopId,
    tripId: party.reef.id,
    bookingIds: party.bookingIds,
    name: "ledger",
  });
  const share = (bookingId: string) =>
    shareNotReturnedToSeat(ctx.db, { shopId, bookingId, checkoutId });
  const held = (bookingId: string) =>
    heldForSeatByCheckout(ctx.db, { shopId, bookingId, checkoutId });
  const refundedOnCheckout = (refundedCents: number) =>
    ctx.db
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents })
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));

  expect(await share(NOBODY)).toBe(0);

  await countRefundToSeat(ctx.db, { shopId, bookingId: sam, checkoutId }, 2_000);
  await refundedOnCheckout(2_000);
  expect([await share(sam), await held(sam)]).toEqual([3_000, 3_000]);
  expect([await share(pat), await held(pat)]).toEqual([SEAT_DEPOSIT_CENTS, SEAT_DEPOSIT_CENTS]);

  await countRefundToSeat(ctx.db, { shopId, bookingId: sam, checkoutId }, 3_000);
  await refundedOnCheckout(9_000);
  expect([await share(sam), await held(sam)]).toEqual([0, 0]);
  expect([await share(pat), await held(pat)]).toEqual([SEAT_DEPOSIT_CENTS, 1_000]);

  await refundedOnCheckout(2 * SEAT_DEPOSIT_CENTS);
  expect(await held(pat)).toBe(0);

  expect(await capRefundsToSeats(ctx.db, { shopId, id: checkoutId }, 1_000)).toBe(2);
  expect(await share(sam)).toBe(4_000);
});

it("asks nothing of the database when no seat is asked about", async () => {
  const log = countQueries(await unseededTestDb());
  expect(await sharesNotReturnedToSeats(log.db, NOBODY, [])).toEqual([]);
  expect(log.count()).toBe(0);
});
