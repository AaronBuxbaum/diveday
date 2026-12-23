import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createBooking } from "@/db/bookings/bookings";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { integrationEvents } from "@/db/schema/index";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions, recordingCheckout } from "@/test/fakes";

const ctx = fileScopedShopContext();
const checkoutProvider = recordingCheckout().provider;

async function settledCheckout(settledTotalCents: number, compPercent?: number) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_comp");
  await setShopStripeAccountStatus(db, "acct_comp", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trip = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((t) =>
    t.title.startsWith("Two-Tank Reef — Molasses"),
  );
  if (!trip) throw new Error("demo reef trip missing");
  await editTrip(db, shop.id, trip.id, {
    title: trip.title,
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    capacity: trip.capacity,
    plannedDives: trip.plannedDives,
    priceCents: 18_000,
  });
  let shopPromo: { id: string; code: string; discountPercent: number } | undefined;
  if (compPercent !== undefined) {
    const minted = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "freedive", discountPercent: compPercent, scope: "all" },
      fakePromotions(),
    );
    if (!minted.ok) throw new Error(`promo failed: ${minted.reason}`);
    shopPromo = { id: minted.promo.id, code: minted.promo.code, discountPercent: compPercent };
  }
  const email = `comp-${settledTotalCents}@example.com`;
  const booked = await createBooking(db, {
    actor: "public",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Comped Diver",
    email,
  });
  if (!booked.ok) throw new Error(`booking failed: ${booked.reason}`);
  const started = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: trip.id,
      bookingIds: [booked.bookingId],
      customerEmail: email,
      successUrl: "https://diveday.example/ok",
      cancelUrl: "https://diveday.example/no",
      describeLine: ({ tripTitle }) => tripTitle,
      ...(shopPromo ? { promotionCode: shopPromo.code, shopPromo } : {}),
    },
    checkoutProvider,
  );
  if (!started.ok) throw new Error(`checkout failed: ${started.reason}`);
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: started.checkout.stripeSessionId,
    expectedAccountId: "acct_comp",
    settledTotalCents,
    settledTaxCents: 0,
  });
  const [event] = await db
    .select({ payload: integrationEvents.payload })
    .from(integrationEvents)
    .where(
      and(
        eq(integrationEvents.shopId, shop.id),
        eq(integrationEvents.entityId, started.checkout.id),
        eq(integrationEvents.eventType, "order.paid"),
      ),
    );
  return z
    .object({
      totalCents: z.number(),
      lineItems: z.array(z.object({ unitAmountCents: z.number() })),
    })
    .parse(event?.payload);
}

describe("an online checkout's sale for the books", () => {
  it("names the fare on a line when the diver paid it", async () => {
    const sale = await settledCheckout(18_000);
    expect(sale.totalCents).toBe(18_000);
    expect(sale.lineItems.map((line) => line.unitAmountCents)).toEqual([18_000]);
  });

  it("still names the fare on a $0 line when a 100% code comped it", async () => {
    const sale = await settledCheckout(0, 100);
    expect(sale.totalCents).toBe(0);
    expect(sale.lineItems.map((line) => line.unitAmountCents)).toEqual([0]);
  });
});
