import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { bookings, checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, recordingCheckout } from "@/test/fakes";
import { callOffThenRefund } from "@/test/refund-after-cancel";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const PRICE = 18_000;
const DEPOSIT = 5_000;
const BALANCE = PRICE - DEPOSIT;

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
  await ctx.db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: "pi_party_deposit" })
    .where(eq(checkoutsOfEitherPurpose.id, deposit.checkout.id));
});

async function depositSettles() {
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: "cs_party_deposit",
    settledTotalCents: 2 * DEPOSIT,
  });
  advanceClock();
}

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
    stripe("cs_sam_balance"),
  );
  if (!balance.ok) throw new Error(balance.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: "cs_sam_balance",
    settledTotalCents: BALANCE,
  });
  advanceClock();
}

async function dashboardRefund(amountRefundedCents: number) {
  const outcome = await recordStripeChargeRefund(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: "pi_party_deposit",
    chargeId: "ch_party_deposit",
    amountRefundedCents,
    occurredAt: nowDate(),
  });
  advanceClock();
  return outcome.status;
}

async function matchParkedTo(bookingId: string) {
  const [held] = await listUnattributedRefunds(ctx.db, ctx.shop.id);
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

const heldBySam = async () => (await getBookingPayment(ctx.db, ctx.shop.id, sam))?.amountCents;

it("takes a whole deposit refund off a seat once when its balance settled first", async () => {
  await depositSettles();
  await samPaysTheRest();
  expect(await heldBySam()).toBe(PRICE);

  expect(await dashboardRefund(2 * DEPOSIT)).toBe("checkout_refunded");

  expect(await heldBySam()).toBe(BALANCE);
  expect(await listUnattributedRefunds(ctx.db, ctx.shop.id)).toEqual([]);
});

it("still sends the balance back when that seat is then cancelled", async () => {
  await depositSettles();
  await samPaysTheRest();
  await dashboardRefund(2 * DEPOSIT);

  await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, sam));
  const refund = await callOffThenRefund(
    ctx.db,
    { shopId: ctx.shop.id, bookingId: sam },
    fakeCheckout({
      refundCheckoutSession: async (_account, session, key) => ({
        status: "refunded",
        refundId: `re_${session}_${key}`,
      }),
    }),
  );
  expect(refund).toEqual({ status: "refunded", amountCents: BALANCE });
});

it("takes only the seat's own half when the whole deposit goes back beside a cancelled seat", async () => {
  await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, pat));
  await depositSettles();
  await samPaysTheRest();
  expect(await heldBySam()).toBe(PRICE);

  expect(await dashboardRefund(2 * DEPOSIT)).toBe("checkout_refunded");

  expect(await heldBySam()).toBe(BALANCE);
});

it("takes a deposit off a seat once when its refund failed and was sent again", async () => {
  await depositSettles();
  await samPaysTheRest();
  await dashboardRefund(DEPOSIT);
  await matchParkedTo(sam);
  expect(await heldBySam()).toBe(BALANCE);

  await recordStripeRefundFailure(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: "pi_party_deposit",
    refund: {
      id: "re_failed",
      amountCents: DEPOSIT,
      currency: "usd",
      status: "failed",
      failureReason: "expired_or_canceled_card",
    },
    occurredAt: nowDate(),
  });
  advanceClock();
  const heldByPat = (await getBookingPayment(ctx.db, ctx.shop.id, pat))?.amountCents;

  expect(await dashboardRefund(DEPOSIT)).toBe("checkout_refunded");

  expect(await listUnattributedRefunds(ctx.db, ctx.shop.id)).toEqual([]);
  expect(await heldBySam()).toBe(BALANCE);
  expect((await getBookingPayment(ctx.db, ctx.shop.id, pat))?.amountCents).toBe(heldByPat);
});
