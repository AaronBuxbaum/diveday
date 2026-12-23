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
import { checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { attributeUnattributedRefund, listUnattributedRefunds } from "./unattributed-refunds";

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
  [pat, sam] = ctx.bookingIds as [string, string];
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

async function paysTheRest(bookingId: string, session: string) {
  const balance = await startBalanceCheckout(
    ctx.db,
    {
      shopId: ctx.shop.id,
      bookingId,
      customerEmail: "party@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: () => "Rest",
    },
    stripe(session),
  );
  if (!balance.ok) throw new Error(balance.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: session,
    settledTotalCents: PRICE - DEPOSIT,
  });
  advanceClock();
}

async function shopRefundsOneDepositInStripe() {
  return recordStripeChargeRefund(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: "pi_party_deposit",
    chargeId: "ch_party_deposit",
    amountRefundedCents: DEPOSIT,
    occurredAt: nowDate(),
  });
}

it("offers a seat for every parked refund when the whole party has paid its balance", async () => {
  await paysTheRest(pat, "cs_pat_balance");
  await paysTheRest(sam, "cs_sam_balance");
  expect((await shopRefundsOneDepositInStripe()).status).toBe("checkout_unattributed");

  const queue = await listUnattributedRefunds(ctx.db, ctx.shop.id);
  for (const held of queue) {
    expect(held.seats.map((seat) => seat.bookingId).sort()).toEqual([pat, sam].sort());
  }
});

it("lets staff match the refund to the seat that has paid its balance", async () => {
  await paysTheRest(sam, "cs_sam_balance");
  await shopRefundsOneDepositInStripe();

  const [held] = await listUnattributedRefunds(ctx.db, ctx.shop.id);
  if (!held) throw new Error("not parked");
  const outcome = await attributeUnattributedRefund(ctx.db, {
    shopId: ctx.shop.id,
    intentId: held.intentId,
    actorPersonId: await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL),
    target: { bookingId: sam },
  });
  expect({
    offered: held.seats.map((seat) => (seat.bookingId === pat ? "pat" : "sam")).sort(),
    outcome: outcome.status,
    sam: (await getBookingPayment(ctx.db, ctx.shop.id, sam))?.amountCents,
  }).toEqual({ offered: ["pat", "sam"], outcome: "attributed", sam: PRICE - DEPOSIT });
});
