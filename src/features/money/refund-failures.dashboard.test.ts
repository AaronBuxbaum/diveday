import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import { recordStripeRefundFailure } from "./refund-failures";

const ctx = fileScopedShopContext();
const PRICE = 10_000;

async function seatPaidThroughOneCheckout(isDeposit = false) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_dash");
  await setShopStripeAccountStatus(db, "acct_dash", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Dashboard refund departure",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: 4,
  });
  if (!trip) throw new Error("departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: PRICE })
    .where(eq(tripsWithDeleted.id, trip.id));
  const seated = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Dashboard Refund Diver",
    email: "dashboard.refund@example.com",
  });
  if (!seated.ok) throw new Error("seat not booked");
  const started = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: trip.id,
      bookingIds: [seated.bookingId],
      customerEmail: "dashboard.refund@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckout(),
  );
  if (!started.ok) throw new Error("checkout not opened");
  await db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: "pi_dash", isDeposit })
    .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id));
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: started.checkout.stripeSessionId,
    settledTotalCents: PRICE,
    settledTaxCents: 0,
  });
  const tell = {
    refunded: async (cumulativeCents: number) => {
      advanceClock();
      await recordStripeChargeRefund(db, {
        stripeAccountId: "acct_dash",
        paymentIntentId: "pi_dash",
        chargeId: "ch_dash",
        amountRefundedCents: cumulativeCents,
        occurredAt: nowDate(),
      });
    },
    failed: async (refundId: string, amountCents: number) => {
      advanceClock();
      await recordStripeRefundFailure(db, {
        stripeAccountId: "acct_dash",
        paymentIntentId: "pi_dash",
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
  };
  const seat = () => getBookingPayment(db, shop.id, seated.bookingId);
  const cashBalance = (cents: number) =>
    setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seated.bookingId,
      status: "paid",
      currency: "usd",
      amountCents: PRICE + cents,
      handHeldCents: cents,
      provider: "stripe",
      providerRef: started.checkout.stripeSessionId,
      method: "cash",
    });
  return { tell, seat, cashBalance };
}

describe("a refund made in the Stripe dashboard that later fails", () => {
  it("puts a fully refunded seat back to paid, holding the whole fare", async () => {
    const { tell, seat } = await seatPaidThroughOneCheckout();
    await tell.refunded(PRICE);
    expect(await seat()).toMatchObject({ status: "refunded", amountCents: 0 });

    await tell.failed("re_dash_all", PRICE);

    expect(await seat()).toMatchObject({ status: "paid", amountCents: PRICE });
  });

  it("puts a partly refunded seat back to paid when its only refund fails", async () => {
    const { tell, seat } = await seatPaidThroughOneCheckout();
    await tell.refunded(4_000);

    await tell.failed("re_dash_part", 4_000);

    expect(await seat()).toMatchObject({ status: "paid", amountCents: PRICE });
  });

  it("keeps a seat partly refunded while another of its refunds still stands", async () => {
    const { tell, seat } = await seatPaidThroughOneCheckout();
    await tell.refunded(4_000);
    await tell.refunded(7_000);

    await tell.failed("re_dash_second", 3_000);

    expect(await seat()).toMatchObject({ status: "partly_refunded", amountCents: 6_000 });
  });

  it("puts a deposit back to deposit paid, not paid in full", async () => {
    const { tell, seat } = await seatPaidThroughOneCheckout(true);
    expect(await seat()).toMatchObject({ status: "deposit_paid" });
    await tell.refunded(PRICE);

    await tell.failed("re_dash_deposit", PRICE);

    expect(await seat()).toMatchObject({ status: "deposit_paid", amountCents: PRICE });
  });

  it("puts a deposit topped up in cash back to paid in full when the card refund fails", async () => {
    const { tell, seat, cashBalance } = await seatPaidThroughOneCheckout(true);
    await cashBalance(5_000);
    await tell.refunded(PRICE);
    expect(await seat()).toMatchObject({ status: "partly_refunded", amountCents: 5_000 });

    await tell.failed("re_dash_topped_up", PRICE);

    expect(await seat()).toMatchObject({
      status: "paid",
      amountCents: PRICE + 5_000,
      handHeldCents: 5_000,
    });
  });

  it("still says cash was taken when a single cent of it is on the seat", async () => {
    const { tell, seat, cashBalance } = await seatPaidThroughOneCheckout(true);
    await cashBalance(1);
    await tell.refunded(PRICE);

    await tell.failed("re_dash_one_cent", PRICE);

    expect(await seat()).toMatchObject({ method: "cash", handHeldCents: 1 });
  });
});
