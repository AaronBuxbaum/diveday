import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { markCheckoutPaidBySessionId } from "@/db/money/checkouts";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { checkoutBookingsOfEitherPurpose, checkoutsOfEitherPurpose } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";

export const DEPOSIT_CENTS = 3_000;
export const BALANCE_CENTS = 7_000;
const ACCOUNT = "acct_two_checkouts";

export type CheckoutName = "deposit" | "balance";

export type SeatPaidTwice = {
  shopId: string;
  bookingId: string;
  checkoutIds: Record<CheckoutName, string>;
  sessionIds: Record<CheckoutName, string>;
  pay: (name: CheckoutName, on?: AppDb) => Promise<void>;
  refunded: (name: CheckoutName, cumulativeCents: number, on?: AppDb) => Promise<void>;
  failed: (name: CheckoutName, refundId: string, amountCents: number, on?: AppDb) => Promise<void>;
  seat: (on?: AppDb) => ReturnType<typeof getBookingPayment>;
};

const intentOf = (name: CheckoutName) => `pi_two_${name}`;

export async function seatPaidByTwoCheckouts(db: AppDb, shopId: string): Promise<SeatPaidTwice> {
  await upsertShopStripeAccount(db, shopId, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trip = await createTrip(db, {
    shopId,
    title: "Deposit then balance",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: 4,
  });
  if (!trip) throw new Error("departure not created");
  const seated = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId: trip.id,
    fullName: "Deposit Then Balance Diver",
    email: "deposit.balance@example.com",
  });
  if (!seated.ok) throw new Error("seat not booked");
  const open = async (name: CheckoutName, cents: number) => {
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId,
        tripId: trip.id,
        currency: "usd",
        amountPerDiverCents: cents,
        totalCents: cents,
        taxCents: 0,
        isDeposit: name === "deposit",
        stripeAccountId: ACCOUNT,
        stripeSessionId: `cs_two_${name}`,
        stripePaymentIntentId: intentOf(name),
      })
      .returning();
    if (!checkout) throw new Error("checkout not opened");
    await db.insert(checkoutBookingsOfEitherPurpose).values({
      shopId,
      checkoutId: checkout.id,
      bookingId: seated.bookingId,
      tripCents: cents,
    });
    return checkout;
  };
  const deposit = await open("deposit", DEPOSIT_CENTS);
  const balance = await open("balance", BALANCE_CENTS);
  const checkouts = { deposit, balance };
  return {
    shopId,
    bookingId: seated.bookingId,
    checkoutIds: { deposit: deposit.id, balance: balance.id },
    sessionIds: { deposit: deposit.stripeSessionId, balance: balance.stripeSessionId },
    pay: async (name, on = db) => {
      advanceClock();
      await markCheckoutPaidBySessionId(
        on,
        checkouts[name].stripeSessionId,
        ACCOUNT,
        checkouts[name].totalCents,
        0,
      );
    },
    refunded: async (name, cumulativeCents, on = db) => {
      advanceClock();
      await recordStripeChargeRefund(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: intentOf(name),
        chargeId: `ch_two_${name}`,
        amountRefundedCents: cumulativeCents,
        occurredAt: nowDate(),
      });
    },
    failed: async (name, refundId, amountCents, on = db) => {
      advanceClock();
      await recordStripeRefundFailure(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: intentOf(name),
        refund: {
          id: refundId,
          amountCents,
          currency: "usd",
          status: "failed",
          failureReason: "expired_or_canceled_card",
        },
        occurredAt: nowDate(),
      });
    },
    seat: (on = db) => getBookingPayment(on, shopId, seated.bookingId),
  };
}
