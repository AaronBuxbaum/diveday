import { randomBytes } from "node:crypto";
import type { AppDb } from "@/db/client";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { listUnfinished } from "@/db/platform/unfinished";
import type { RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fakeCheckout } from "@/test/fakes";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import { setBookingPayment } from "@/test/seat-payment";
import { recordStripeRefundFailure } from "./refund-failures";

const PRICE = 12_000;

export async function paidSeat(db: AppDb) {
  const suffix = randomBytes(4).toString("hex");
  const { id: shopId } = await insertShop(db);
  const person = await insertPerson(db, shopId, { fullName: "Nora Quinn" });
  const trip = await insertTrip(db, shopId, {
    startsAt: new Date(nowMs() + 100 * HOUR_MS),
    endsAt: new Date(nowMs() + 104 * HOUR_MS),
    cancellationWindowHours: 48,
  });
  const { id: bookingId } = await insertBooking(db, {
    shopId,
    tripId: trip.id,
    personId: person.id,
  });
  const account = `acct_${suffix}`;
  await upsertShopStripeAccount(db, shopId, account);
  await setShopStripeAccountStatus(db, account, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const session = `cs_${suffix}`;
  const pi = `pi_${suffix}`;
  await openSeatCheckout(db, {
    shopId,
    tripId: trip.id,
    bookingIds: [bookingId],
    cents: PRICE,
    isDeposit: false,
    accountId: account,
    sessionId: session,
    paymentIntentId: pi,
    settledAt: nowDate(),
  });
  await setBookingPayment(db, {
    shopId,
    bookingId,
    status: "paid",
    amountCents: PRICE,
    currency: "usd",
    provider: "stripe",
    providerRef: session,
  });
  return { shopId, bookingId, account, session, pi };
}

export function provider(answer: () => Promise<RefundCheckoutResult>) {
  const keys: string[] = [];
  const checkout = fakeCheckout({
    async refundCheckoutSession(_account, _ref, key) {
      keys.push(key);
      return answer();
    },
  });
  return { checkout, keys };
}

export const fails = (
  db: Parameters<typeof recordStripeRefundFailure>[0],
  seat: Awaited<ReturnType<typeof paidSeat>>,
) =>
  recordStripeRefundFailure(
    db,
    {
      stripeAccountId: seat.account,
      paymentIntentId: seat.pi,
      refund: {
        id: `re_${seat.session}_1`,
        amountCents: PRICE,
        currency: "usd",
        status: "failed",
        failureReason: null,
      },
      occurredAt: nowDate(),
    },
    {
      findSource: async () => ({ status: "checkout_session", stripeSessionId: seat.session }),
    },
  );

export const listed = async (db: AppDb, shopId: string) =>
  (await listUnfinished(db, shopId, "owed_cancellation_refund")).map((r) => [
    r.reason,
    r.cancelledBy,
  ]);
