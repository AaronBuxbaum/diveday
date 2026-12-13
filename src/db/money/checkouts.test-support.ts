import { createBookingParty } from "@/db/bookings/bookings";
import { askAnytime } from "@/db/bookings/interests";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getActiveTripPromoByCode } from "@/features/money/trip-promos";
import type {
  CheckoutSessionLookupResult,
  CheckoutSessionSnapshot,
} from "@/lib/money/payments/checkout";
import { type fileScopedShopContext, seededShopContext } from "@/test/db";
import { sendDeal } from "@/test/deal";
import { fakePromotions } from "@/test/fakes";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

/**
 * A live trip-scoped last-minute deal on `tripId`, minted the way a shop really
 * mints one — someone on the last-minute list, a real offer with a discount, then
 * the diver's typed code resolved back through `getActiveTripPromoByCode`. That
 * whole path leaves both shop-promo columns null on the checkout, which is
 * exactly the condition PAY-M3's last flavor lives in.
 */
export async function sentTripDeal(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
  tripId: string,
  discountPercent: number,
) {
  await askAnytime(db, {
    shopId,
    fullName: "Nora Quinn",
    email: "nora@example.com",
    declaration: { level: "open_water" as const, noCertification: false, nitrox: false },
  });
  const blast = await sendDeal(
    db,
    { shopId, shopSlug: "blue-mantis", tripId, discountPercent },
    fakePromotions(),
  );
  if (!blast.ok) throw new Error(`last-minute blast failed: ${blast.reason}`);
  const promo = await getActiveTripPromoByCode(db, { shopId, tripId, code: blast.code });
  if (!promo) throw new Error("last-minute code did not resolve");
  return promo;
}

export function retrieved(session: Partial<CheckoutSessionSnapshot>): CheckoutSessionLookupResult {
  return {
    status: "ok",
    session: {
      stripeSessionId: "cs_1",
      stripeStatus: "open",
      paymentStatus: "unpaid",
      checkoutUrl: null,
      // Null by default: "Stripe reported no total", not "collected nothing".
      amountTotalCents: null,
      taxAmountCents: null,
      // Null by default for the same reason: Stripe creates a Customer only
      // `if_required`, so a session nobody paid never has one.
      stripeCustomerId: null,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      ...session,
    },
  };
}

export const REEF_PRICE_CENTS = 18_000;

/** The seeded reef trip, priced for checkout (seed trips are unpriced by default). */
export async function pricedReefTrip(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
) {
  const trips = await upcomingTripsWithCounts(db, shopId, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  await editTrip(db, shopId, reef.id, {
    title: reef.title,
    startsAt: reef.startsAt,
    endsAt: reef.endsAt,
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: REEF_PRICE_CENTS,
  });
  return reef;
}

/** A connected, charges-enabled shop with a priced future trip and a fresh two-diver party. */
export function checkoutContextFor(ctx: ReturnType<typeof fileScopedShopContext>) {
  return async function checkoutContext({ fresh = false } = {}) {
    const { db, shop } = fresh ? await seededShopContext() : ctx;
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    await setShopStripeAccountStatus(db, "acct_test", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const reef = await pricedReefTrip(db, shop.id);
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: reef.id,
        fullName: "Pat Party",
        email: "pat@example.com",
      },
      {
        actor: "staff",
        shopId: shop.id,
        tripId: reef.id,
        fullName: "Sam Second",
        email: "sam@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`party booking failed: ${party.reason}`);
    const bookingIds = party.bookings.map((b) => b.bookingId);
    return { db, shop, reef, bookingIds };
  };
}

/**
 * Stands in for the caller's message bundle. The real callers compose these
 * words from `checkoutLine.*` (docs ADR 20260731-domain-layer-copy-leaks); the
 * marker prefixes make it obvious in an assertion that the label came from the
 * caller and not from `src/db`.
 */
export function describeTestLine({
  isDeposit,
  tripTitle,
}: {
  isDeposit: boolean;
  tripTitle: string;
}) {
  return isDeposit ? `DEPOSIT:${tripTitle}` : `FULL:${tripTitle}`;
}

export function startInput(shopId: string, tripId: string, bookingIds: string[]) {
  return {
    shopId,
    tripId,
    bookingIds,
    customerEmail: "pat@example.com",
    successUrl: "https://diveday.example/return",
    cancelUrl: "https://diveday.example/cancel",
    describeLine: describeTestLine,
  };
}
