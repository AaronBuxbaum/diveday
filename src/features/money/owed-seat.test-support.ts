import { cancelBooking, createBookingParty, selfCancelBooking } from "@/db/bookings/bookings";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { CheckoutProvider, RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { nowMs } from "@/lib/time/clock";
import type { seededShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";

const PRICE = 15_000;

export function checkout(refund: RefundCheckoutResult): CheckoutProvider {
  return {
    async createCheckoutSession() {
      return {
        status: "created",
        stripeSessionId: "cs_owed",
        stripeStatus: "open",
        paymentStatus: "unpaid",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_owed",
        amountTotalCents: PRICE,
        taxAmountCents: null,
        stripeCustomerId: null,
        expiresAt: new Date(nowMs() + 24 * 60 * 60 * 1000),
      };
    },
    async retrieveCheckoutSession() {
      return { status: "failed" };
    },
    async refundCheckoutSession() {
      return refund;
    },
  };
}

/** One diver on a reef trip with a 48-hour window (or none), paid by card or at the counter, then canceled. */
export async function cancelledSeat(
  { db, shop }: Pick<Awaited<ReturnType<typeof seededShopContext>>, "db" | "shop">,
  paidBy: "card" | "counter",
  windowHours: number | null = 48,
  by: "diver" | "shop" = "diver",
) {
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: reef.startsAt,
    endsAt: reef.endsAt,
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: PRICE,
    cancellationWindowHours: windowHours,
  });
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Ana Owed",
      email: "ana@example.com",
    },
  ]);
  if (!party.ok) throw new Error("booking failed");
  const bookingId = party.bookings[0].bookingId;
  if (paidBy === "card") {
    await upsertShopStripeAccount(db, shop.id, "acct_owed");
    await setShopStripeAccountStatus(db, "acct_owed", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const start = await startBookingCheckout(
      db,
      {
        shopId: shop.id,
        tripId: reef.id,
        bookingIds: [bookingId],
        customerEmail: "ana@example.com",
        successUrl: "https://diveday.example/return",
        cancelUrl: "https://diveday.example/cancel",
        describeLine: ({ tripTitle }) => tripTitle,
      },
      checkout({ status: "refunded", refundId: "re_seed" }),
    );
    if (!start.ok) throw new Error("checkout start failed");
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: null,
    });
  } else {
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: PRICE,
      note: "cash at counter",
    });
  }
  const insideWindow = new Date(reef.startsAt.getTime() - 72 * 60 * 60 * 1000);
  if (by === "shop") await cancelBooking(db, shop.id, bookingId, { now: insideWindow });
  else await selfCancelBooking(db, { shopId: shop.id, bookingId, now: insideWindow });
  return {
    db,
    shopId: shop.id,
    bookingId,
    insideWindow,
    pastDeadline: new Date(reef.startsAt.getTime() - 60 * 60 * 1000),
  };
}
