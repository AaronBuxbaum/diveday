import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  capturedTotalCents,
  heldForSeatByCheckout,
  seatAsks,
  shareNotReturnedToSeat,
  sharesNotReturnedToSeats,
} from "@/db/money/checkout-shares";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import {
  checkoutContextFor,
  REEF_PRICE_CENTS,
  startInput,
} from "@/db/money/checkouts.test-support";
import { checkoutsOfEitherPurpose } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let checkout: typeof checkoutsOfEitherPurpose.$inferSelect;
let seat: string;

beforeEach(async () => {
  ctx = await checkoutContext();
  seat = ctx.bookingIds[0];
  const started = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
    fakeCheckout(),
  );
  if (!started.ok) throw new Error(started.reason);
  checkout = started.checkout;
  await markCheckoutPaidBySessionId(ctx.db, { stripeSessionId: checkout.stripeSessionId });
});

describe("what a checkout still holds for a seat", () => {
  const held = (shopId = ctx.shop.id, bookingId = seat) =>
    heldForSeatByCheckout(ctx.db, { shopId, bookingId, checkoutId: checkout.id });
  const refunded = (refundedCents: number) =>
    ctx.db
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents })
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));

  it("is the seat's own share, and nothing for a seat or a shop it never served", async () => {
    expect(await held()).toBe(REEF_PRICE_CENTS);
    expect(await held(ctx.shop.id, crypto.randomUUID())).toBe(0);
    expect(await held(crypto.randomUUID())).toBe(0);
  });

  it("answers nothing when asked about no seat", async () => {
    expect(await sharesNotReturnedToSeats(ctx.db, ctx.shop.id, [])).toEqual([]);
  });

  it("is never more than the charge has left after refunds", async () => {
    await refunded(checkout.totalCents - 500);
    expect(await held()).toBe(500);
    await refunded(checkout.totalCents);
    expect(await held()).toBe(0);
  });
});

it("has the seat's share left to give back, and nothing for a seat it never served", async () => {
  const pairs = [seat, crypto.randomUUID()].map((bookingId) => ({
    bookingId,
    checkoutId: checkout.id,
  }));
  expect(await sharesNotReturnedToSeats(ctx.db, ctx.shop.id, pairs)).toEqual([REEF_PRICE_CENTS, 0]);
  expect(
    await Promise.all(
      pairs.map((pair) => shareNotReturnedToSeat(ctx.db, { shopId: ctx.shop.id, ...pair })),
    ),
  ).toEqual([REEF_PRICE_CENTS, 0]);
});

it("asks nothing for a seat whose fare was free, and the party price where none was kept", () => {
  const row = { bookingId: seat, gearCents: 200, passThroughCents: 30 };
  const asked = (tripCents: number | null) =>
    seatAsks({ amountPerDiverCents: 9_000 }, [{ ...row, tripCents }])[0]?.askedCents;
  expect(asked(0)).toBe(230);
  expect(asked(null)).toBe(9_230);
});

it("counts the tax added on top when Stripe gave no total", () => {
  const taxed = { ...checkout, settledTotalCents: null, taxEnabled: true, taxInclusive: false };
  expect(capturedTotalCents({ ...taxed, taxCents: 700 })).toBe(checkout.totalCents + 700);
});
