import { createBookingParty } from "@/db/bookings/bookings";
import { startBookingCheckout } from "@/db/money/checkouts";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { setShopTaxEnabled } from "@/db/shop-setup/shops.test-support";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import type { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";

export const NOW = new Date("2026-08-01T12:00:00Z");
export const HOUR_MS = 60 * 60 * 1000;

/** The shared checkout stub; sessions expire relative to this file's `NOW`, where the scan runs. */
export function fakeCheckoutProvider(
  retrieve: CheckoutProvider["retrieveCheckoutSession"],
): CheckoutProvider {
  const stub = fakeCheckout({ retrieveCheckoutSession: retrieve });
  return fakeCheckout({
    retrieveCheckoutSession: retrieve,
    async createCheckoutSession(request) {
      const session = await stub.createCheckoutSession(request);
      if (session.status !== "created") return session;
      return { ...session, expiresAt: new Date(NOW.getTime() + 24 * HOUR_MS) };
    },
  });
}

export const stillOpen: CheckoutProvider["retrieveCheckoutSession"] = async () => ({
  status: "ok",
  session: {
    stripeSessionId: "cs_1",
    stripeStatus: "open",
    paymentStatus: "unpaid",
    checkoutUrl: "https://checkout.stripe.com/c/pay/cs_1",
    amountTotalCents: 18_000,
    taxAmountCents: null,
    // An open session has no Customer: Stripe mints one only `if_required`.
    stripeCustomerId: null,
    expiresAt: new Date(NOW.getTime() + 24 * HOUR_MS),
  },
});

export const alreadyPaid: CheckoutProvider["retrieveCheckoutSession"] = async () => ({
  status: "ok",
  session: {
    stripeSessionId: "cs_1",
    stripeStatus: "complete",
    paymentStatus: "paid",
    checkoutUrl: null,
    amountTotalCents: 18_000,
    taxAmountCents: null,
    stripeCustomerId: "cus_recovered",
    expiresAt: NOW,
  },
});

export const alreadyPaidWithTax: CheckoutProvider["retrieveCheckoutSession"] = async () => ({
  status: "ok",
  session: {
    stripeSessionId: "cs_1",
    stripeStatus: "complete",
    paymentStatus: "paid",
    checkoutUrl: null,
    amountTotalCents: 19_800,
    taxAmountCents: 1_800,
    stripeCustomerId: "cus_recovered_with_tax",
    expiresAt: NOW,
  },
});

export async function startPendingCheckout(
  ctx: ReturnType<typeof fileScopedShopContext>,
  partySize: 1 | 2 = 1,
  taxEnabled = false,
) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const upcoming = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = upcoming.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  // Pinned safely after NOW regardless of the seed's own (real-clock-relative)
  // dates — the departed-trip check below needs a trip that's still upcoming
  // by default, with individual tests free to backdate it themselves.
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: new Date(NOW.getTime() + 48 * HOUR_MS),
    endsAt: new Date(NOW.getTime() + 48 * HOUR_MS + 3 * HOUR_MS),
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: 18_000,
  });
  if (taxEnabled) await setShopTaxEnabled(db, shop.id, true);
  const party = await createBookingParty(
    db,
    partySize === 2
      ? [
          {
            actor: "staff" as const,
            shopId: shop.id,
            tripId: reef.id,
            fullName: "Casey Cart",
            email: "casey-cart@example.com",
          },
          {
            actor: "staff" as const,
            shopId: shop.id,
            tripId: reef.id,
            fullName: "Robin Cart",
            email: "robin-cart@example.com",
          },
        ]
      : [
          {
            actor: "staff" as const,
            shopId: shop.id,
            tripId: reef.id,
            fullName: "Casey Cart",
            email: "casey-cart@example.com",
          },
        ],
  );
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingIds = party.bookings.map((b) => b.bookingId);

  const started = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: reef.id,
      bookingIds,
      customerEmail: "casey-cart@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckoutProvider(stillOpen),
  );
  if (!started.ok) throw new Error(`checkout start failed: ${started.reason}`);

  return { db, shop, tripId: reef.id, checkoutId: started.checkout.id, bookingIds };
}
