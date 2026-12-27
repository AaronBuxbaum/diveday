import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund, refundBookingOnShopCancellation } from "@/db/money/refunds";
import { bookings, checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, recordingCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const PRICE = 18_000;
const DEPOSIT = 5_000;

let ctx: Awaited<ReturnType<typeof checkoutContext>>;
let pat: string;
let sam: string;

function stripe(stripeSessionId: string) {
  return recordingCheckout({
    createCheckoutSession: async (request) => ({
      status: "created",
      stripeSessionId,
      stripeStatus: "open",
      paymentStatus: "unpaid",
      checkoutUrl: `https://checkout.stripe.com/c/pay/${stripeSessionId}`,
      amountTotalCents: request.lineItems.reduce(
        (sum, line) => sum + line.unitAmountCents * line.quantity,
        0,
      ),
      taxAmountCents: null,
      stripeCustomerId: null,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    }),
  }).provider;
}

beforeEach(async () => {
  ctx = await checkoutContext();
  [pat, sam] = ctx.bookingIds;
  await ctx.db
    .update(tripsWithDeleted)
    .set({ depositCents: DEPOSIT })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
  const deposit = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
    stripe("cs_party_deposit"),
  );
  if (!deposit.ok) throw new Error(deposit.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: "cs_party_deposit",
    settledTotalCents: 2 * DEPOSIT,
  });
  await ctx.db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: "pi_party_deposit" })
    .where(eq(checkoutsOfEitherPurpose.id, deposit.checkout.id));
  advanceClock();
});

async function samPaysTheRest() {
  const balance = await startBalanceCheckout(
    ctx.db,
    {
      shopId: ctx.shop.id,
      bookingId: sam,
      customerEmail: "sam@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: () => "Rest",
    },
    stripe("cs_party_balance"),
  );
  if (!balance.ok) throw new Error(balance.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: "cs_party_balance",
    settledTotalCents: PRICE - DEPOSIT,
  });
  advanceClock();
}

async function cancelAndRefund(bookingId: string) {
  await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
  const refund = await refundBookingOnShopCancellation(
    ctx.db,
    { shopId: ctx.shop.id, bookingId, owedAfterCancel: true },
    fakeCheckout({
      refundCheckoutSession: async (_account, session, key) => ({
        status: "refunded",
        refundId: `re_${session}_${key}`,
      }),
    }),
  );
  advanceClock();
  return refund;
}

const seat = (bookingId: string) => getBookingPayment(ctx.db, ctx.shop.id, bookingId);

it("matches a dashboard refund of the shared deposit to neither seat while both still hold it", async () => {
  await samPaysTheRest();

  const outcome = await recordStripeChargeRefund(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: "pi_party_deposit",
    chargeId: "ch_party_deposit",
    amountRefundedCents: DEPOSIT,
    occurredAt: nowDate(),
  });

  expect(outcome.status).toBe("checkout_unattributed");
  expect(await seat(pat)).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT });
  expect(await seat(sam)).toMatchObject({ status: "paid", amountCents: PRICE });
});

it("keeps one seat's deposit on it after the other seat's half is refunded", async () => {
  expect(await cancelAndRefund(pat)).toEqual({ status: "refunded", amountCents: DEPOSIT });

  await samPaysTheRest();

  expect((await seat(sam))?.amountCents).toBe(PRICE);
  expect(await cancelAndRefund(sam)).toEqual({ status: "refunded", amountCents: PRICE });
});
