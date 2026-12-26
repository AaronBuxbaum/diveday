import { eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { checkoutContextFor } from "@/db/money/checkouts.test-support";
import { bookings, checkoutBookingsOfEitherPurpose, paymentOperationIntents } from "@/db/schema";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { claimCheckoutAttempt, openCheckoutPage } from "./open";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

let ctx: Awaited<ReturnType<typeof checkoutContext>>;

beforeEach(async () => {
  ctx = await checkoutContext();
});

const claim = () =>
  claimCheckoutAttempt(
    ctx.db,
    { shopId: ctx.shop.id, tripId: ctx.reef.id, bookingIds: ctx.bookingIds },
    async () => true,
  );

async function claimed() {
  const attempt = await claim();
  if (!attempt.ok) throw new Error(attempt.reason);
  return attempt.intentId;
}

function open(intentId: string, provider: CheckoutProvider) {
  return openCheckoutPage(ctx.db, provider, {
    intentId,
    session: {
      stripeAccountId: "acct_test",
      currency: "usd",
      lineItems: [{ description: "Seat", unitAmountCents: 5_000, quantity: 2 }],
      customerEmail: "pat@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      taxEnabled: false,
      taxInclusive: false,
    },
    quote: {
      shopId: ctx.shop.id,
      tripId: ctx.reef.id,
      amountPerDiverCents: 5_000,
      totalCents: 10_000,
      passThroughCents: 0,
      isDeposit: false,
      dealId: null,
      promoCode: null,
      appliedDiscountPercent: null,
      appliedDiscountCents: null,
      discountOffCents: null,
    },
    seats: ctx.bookingIds.map((bookingId) => ({
      bookingId,
      tripCents: 5_000,
      gearCents: 0,
      passThroughCents: 0,
    })),
  });
}

async function claimsHeld() {
  const seats = await ctx.db
    .select({ claim: bookings.pendingCheckoutIntentId })
    .from(bookings)
    .where(inArray(bookings.id, ctx.bookingIds));
  return seats.map((seat) => seat.claim);
}

const operations = () =>
  ctx.db
    .select()
    .from(paymentOperationIntents)
    .where(eq(paymentOperationIntents.tripId, ctx.reef.id));

describe("a checkout attempt", () => {
  it("opens nothing for seats paid while it was starting, and lets them go", async () => {
    const attempt = await claimCheckoutAttempt(
      ctx.db,
      { shopId: ctx.shop.id, tripId: ctx.reef.id, bookingIds: ctx.bookingIds },
      async () => false,
    );
    expect(attempt).toEqual({ ok: false, reason: "already_paid" });
    expect(await claimsHeld()).toEqual(ctx.bookingIds.map(() => null));
    expect((await operations()).map((operation) => operation.status)).toEqual(["failed"]);
  });

  it("records the page, its seats and Stripe's session, then lets the seats go", async () => {
    const intentId = await claimed();
    const opened = await open(intentId, fakeCheckout());
    if (!opened.ok) throw new Error(opened.reason);

    const seats = await ctx.db
      .select()
      .from(checkoutBookingsOfEitherPurpose)
      .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, opened.checkout.id));
    expect(seats.map((seat) => seat.bookingId).sort()).toEqual([...ctx.bookingIds].sort());
    expect(await operations()).toEqual([
      expect.objectContaining({
        id: intentId,
        status: "succeeded",
        stripeObjectId: opened.checkout.stripeSessionId,
      }),
    ]);
    expect(await claimsHeld()).toEqual([null, null]);
  });

  it("is on record as failed when Stripe opens nothing, and the seats can try again", async () => {
    const intentId = await claimed();
    const refusing = fakeCheckout({ createCheckoutSession: async () => ({ status: "failed" }) });
    expect(await open(intentId, refusing)).toEqual({ ok: false, reason: "checkout_unavailable" });
    expect(await operations()).toEqual([
      expect.objectContaining({ id: intentId, status: "failed", errorMessage: "failed" }),
    ]);
    expect(await claimsHeld()).toEqual([null, null]);
  });
});
