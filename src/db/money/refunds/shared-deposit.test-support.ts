import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  markCheckoutPaidBySessionId,
  recordCheckoutPaymentIntent,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { startInput } from "@/db/money/checkouts.test-support";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { recordingCheckout } from "@/test/fakes";

export const SEAT_DEPOSIT_CENTS = 5_000;

function openedSession(stripeSessionId: string, amountTotalCents: number) {
  return recordingCheckout({
    createCheckoutSession: async () => ({
      status: "created",
      stripeSessionId,
      stripeStatus: "open",
      paymentStatus: "unpaid",
      checkoutUrl: `https://checkout.stripe.com/c/pay/${stripeSessionId}`,
      amountTotalCents,
      taxAmountCents: null,
      stripeCustomerId: null,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    }),
  }).provider;
}

export async function payBalance(
  db: AppDb,
  seat: { shopId: string; bookingId: string; balanceCents: number },
): Promise<void> {
  const sessionId = `cs_balance_${seat.bookingId}`;
  const balance = await startBalanceCheckout(
    db,
    {
      shopId: seat.shopId,
      bookingId: seat.bookingId,
      customerEmail: "party@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: () => "Rest",
    },
    openedSession(sessionId, seat.balanceCents),
  );
  if (!balance.ok) throw new Error(balance.reason);
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: sessionId,
    settledTotalCents: seat.balanceCents,
  });
  advanceClock();
}

export async function payPartyDeposit(
  db: AppDb,
  party: { shopId: string; tripId: string; bookingIds: string[]; name: string },
): Promise<string> {
  const sessionId = `cs_${party.name}`;
  const totalCents = SEAT_DEPOSIT_CENTS * party.bookingIds.length;
  await db
    .update(tripsWithDeleted)
    .set({ depositCents: SEAT_DEPOSIT_CENTS })
    .where(eq(tripsWithDeleted.id, party.tripId));
  const deposit = await startBookingCheckout(
    db,
    startInput(party.shopId, party.tripId, party.bookingIds),
    openedSession(sessionId, totalCents),
  );
  if (!deposit.ok) throw new Error(deposit.reason);
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: sessionId,
    settledTotalCents: totalCents,
  });
  await recordCheckoutPaymentIntent(db, {
    stripeSessionId: sessionId,
    paymentIntentId: `pi_${party.name}`,
  });
  advanceClock();
  return deposit.checkout.id;
}

export async function refundInDashboard(db: AppDb, name: string, amountRefundedCents: number) {
  const outcome = await recordStripeChargeRefund(db, {
    stripeAccountId: "acct_test",
    paymentIntentId: `pi_${name}`,
    chargeId: `ch_${name}`,
    amountRefundedCents,
    occurredAt: nowDate(),
  });
  advanceClock();
  return outcome.status;
}
