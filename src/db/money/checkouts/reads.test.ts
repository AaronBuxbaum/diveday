import { expect, it } from "vitest";
import { recordCheckoutPaymentIntent, recordCheckoutStripeCustomer } from "@/db/money/checkouts";
import { fileScopedShopContext } from "@/test/db";
import { seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();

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
