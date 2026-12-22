import { expect, it } from "vitest";
import {
  heldForSeatByCheckout,
  recordCheckoutPaymentIntent,
  recordCheckoutStripeCustomer,
} from "@/db/money/checkouts";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000000";

it("holds a checkout's money only for the seat and the shop it was paid for", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  const { deposit } = two.checkoutIds;

  expect(await heldForSeatByCheckout(ctx.db, two.shopId, two.bookingId, deposit)).toBe(
    DEPOSIT_CENTS,
  );
  expect(await heldForSeatByCheckout(ctx.db, two.shopId, NOBODY, deposit)).toBe(0);
  expect(await heldForSeatByCheckout(ctx.db, NOBODY, two.bookingId, deposit)).toBe(0);
});

it("records no blank Stripe customer or payment", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  const stripeSessionId = two.sessionIds.deposit;

  expect(
    await recordCheckoutStripeCustomer(ctx.db, { stripeSessionId, stripeCustomerId: " " }),
  ).toBe(false);
  expect(await recordCheckoutPaymentIntent(ctx.db, { stripeSessionId, paymentIntentId: " " })).toBe(
    false,
  );
});
