import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { shareNotReturnedToSeat } from "@/db/money/checkout-shares";
import { checkoutContextFor, REEF_PRICE_CENTS } from "@/db/money/checkouts.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { refundBookingOnShopCancellation } from "@/db/money/refunds";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  payBalance,
  payPartyDeposit,
  refundInDashboard,
  SEAT_DEPOSIT_CENTS,
} from "./shared-deposit.test-support";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let pat: string;
let sam: string;
let checkoutId: string;

beforeEach(async () => {
  ctx = await checkoutContext();
  [pat, sam] = ctx.bookingIds as [string, string];
  checkoutId = await payPartyDeposit(ctx.db, {
    shopId: ctx.shop.id,
    tripId: ctx.reef.id,
    bookingIds: ctx.bookingIds,
    name: "first_party",
  });
});

const shareLeft = (bookingId: string) =>
  shareNotReturnedToSeat(ctx.db, { shopId: ctx.shop.id, bookingId, checkoutId });
const seat = (bookingId: string) => getBookingPayment(ctx.db, ctx.shop.id, bookingId);
const queue = () => listUnattributedRefunds(ctx.db, ctx.shop.id);

async function matchTo(bookingId: string) {
  const [held] = await queue();
  if (!held) throw new Error("not parked");
  const outcome = await attributeUnattributedRefund(ctx.db, {
    shopId: ctx.shop.id,
    intentId: held.intentId,
    actorPersonId: await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL),
    target: { bookingId },
  });
  advanceClock();
  return outcome.status;
}

async function cancelAndRefund(bookingId: string) {
  await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
  const refund = await refundBookingOnShopCancellation(
    ctx.db,
    { shopId: ctx.shop.id, bookingId },
    fakeCheckout({
      refundCheckoutSession: async () => ({ status: "refunded", refundId: `re_${bookingId}` }),
    }),
  );
  advanceClock();
  return refund.status;
}

it("counts a refund to the only seat still holding the deposit", async () => {
  await refundInDashboard(ctx.db, "first_party", SEAT_DEPOSIT_CENTS);
  await matchTo(sam);
  expect(await shareLeft(sam)).toBe(0);

  expect(await refundInDashboard(ctx.db, "first_party", 2 * SEAT_DEPOSIT_CENTS)).toBe(
    "checkout_refunded",
  );

  expect(await seat(pat)).toMatchObject({ status: "refunded", amountCents: 0 });
  expect(await shareLeft(pat)).toBe(0);
});

it("asks nobody when the other seat got its deposit back and holds only its balance", async () => {
  const balanceCents = REEF_PRICE_CENTS - SEAT_DEPOSIT_CENTS;
  await payBalance(ctx.db, { shopId: ctx.shop.id, bookingId: sam, balanceCents });
  await refundInDashboard(ctx.db, "first_party", SEAT_DEPOSIT_CENTS);
  await matchTo(sam);

  expect(await refundInDashboard(ctx.db, "first_party", 2 * SEAT_DEPOSIT_CENTS)).toBe(
    "checkout_refunded",
  );

  expect(await seat(sam)).toMatchObject({ amountCents: balanceCents });
  expect(await seat(pat)).toMatchObject({ status: "refunded", amountCents: 0 });
});

it("still asks staff when the other seat holds one last cent", async () => {
  await refundInDashboard(ctx.db, "first_party", SEAT_DEPOSIT_CENTS - 1);
  await matchTo(sam);

  expect(await refundInDashboard(ctx.db, "first_party", 2 * SEAT_DEPOSIT_CENTS - 1)).toBe(
    "checkout_unattributed",
  );

  const [held] = await queue();
  expect(held?.seats).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ bookingId: sam, heldCents: 1 }),
      expect.objectContaining({ bookingId: pat, heldCents: SEAT_DEPOSIT_CENTS }),
    ]),
  );
});

it("offers each parked refund only the seats its own checkout paid for", async () => {
  const roomy = (await upcomingTripsWithCounts(ctx.db, ctx.shop.id, nowDate())).find(
    (trip) => trip.id !== ctx.reef.id && trip.capacity - trip.booked >= 2,
  );
  if (!roomy) throw new Error("no other trip with two free seats");
  await ctx.db
    .update(tripsWithDeleted)
    .set({ priceCents: 18_000 })
    .where(eq(tripsWithDeleted.id, roomy.id));
  const other = await createBookingParty(
    ctx.db,
    ["Ada Other", "Bea Other"].map((fullName) => ({
      actor: "staff" as const,
      shopId: ctx.shop.id,
      tripId: roomy.id,
      fullName,
      email: `${fullName.slice(0, 3).toLowerCase()}@example.com`,
    })),
  );
  if (!other.ok) throw new Error(other.reason);
  const otherIds = other.bookings.map((booking) => booking.bookingId);
  const otherCheckoutId = await payPartyDeposit(ctx.db, {
    shopId: ctx.shop.id,
    tripId: roomy.id,
    bookingIds: otherIds,
    name: "second_party",
  });
  await refundInDashboard(ctx.db, "first_party", SEAT_DEPOSIT_CENTS);
  await refundInDashboard(ctx.db, "second_party", SEAT_DEPOSIT_CENTS);

  const offered = Object.fromEntries(
    (await queue()).map((held) => [
      held.checkoutId,
      held.seats.map((entry) => entry.bookingId).sort(),
    ]),
  );

  expect(offered).toEqual({
    [checkoutId]: [pat, sam].sort(),
    [otherCheckoutId]: [...otherIds].sort(),
  });
});

it("gives a seat its share back when its refund fails after both seats were refunded", async () => {
  expect(await cancelAndRefund(pat)).toBe("refunded");
  expect(await cancelAndRefund(sam)).toBe("refunded");
  expect([await shareLeft(pat), await shareLeft(sam)]).toEqual([0, 0]);

  await recordStripeRefundFailure(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: "pi_first_party",
    refund: {
      id: `re_${sam}`,
      amountCents: SEAT_DEPOSIT_CENTS,
      currency: "usd",
      status: "failed",
      failureReason: "expired_or_canceled_card",
    },
    occurredAt: nowDate(),
  });

  expect([await shareLeft(pat), await shareLeft(sam)]).toEqual([0, SEAT_DEPOSIT_CENTS]);
});
