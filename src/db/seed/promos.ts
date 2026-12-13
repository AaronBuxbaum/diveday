import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  deals,
  includingRemoved,
  peopleWithRemoved,
} from "@/db/schema";
import { at } from "./clock";

/**
 * Shop-wide discounts, including one settled use of REEF10. The demo never
 * connects Stripe, so its provider ids and settled amount are representative
 * fixtures only; they let the Promos page demonstrate both a live code and
 * the redemption history that follows a completed checkout.
 */
async function seedPromosInTransaction(
  db: DbExecutor,
  shopId: string,
  booking: { id: string; tripId: string } | undefined,
): Promise<void> {
  await db
    .insert(deals)
    .values([
      {
        shopId,
        code: "REEF10",
        description: "Standing returning-diver discount",
        discountPercent: 10,
        scope: "all" as const,
        status: "active" as const,
        stripeCouponId: "coupon_demo_reef10",
        stripePromotionCodeId: "promo_demo_reef10",
        createdAt: at(-30, 9),
      },
      {
        shopId,
        code: "OPENWATER25",
        description: "Course push — expired, kept as history",
        discountPercent: 25,
        scope: "courses" as const,
        status: "active" as const,
        maxRedemptions: 20,
        expiresAt: at(-1, 12),
        stripeCouponId: "coupon_demo_ow25",
        stripePromotionCodeId: "promo_demo_ow25",
        createdAt: at(-45, 9),
      },
    ])
    .onConflictDoNothing();

  const [reef10] = await db
    .select()
    .from(deals)
    .where(and(eq(deals.shopId, shopId), eq(deals.code, "REEF10")));
  if (!reef10) throw new Error("seedPromos: REEF10 promo missing after insert");

  // One already-settled booking makes the staff list's redemption count an
  // honest payment-history fact, not a fabricated aggregate. Booking payment
  // rows are seeded separately; this historical checkout mirrors the Stripe
  // completion that produced that paid state.
  if (!booking) return;
  const [source] = await db
    .select({
      amountCents: bookingPayments.amountCents,
      email: peopleWithRemoved.email,
      tripId: bookings.tripId,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(bookingPayments, eq(bookingPayments.bookingId, bookings.id))
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, booking.id)))
    .orderBy(bookingPayments.amountCents, bookingPayments.id)
    .limit(1);
  if (!source || source.tripId !== booking.tripId || source.amountCents === null) return;
  const settledTotalCents = Math.round(
    source.amountCents * (1 - (reef10.discountPercent ?? 0) / 100),
  );
  const stripeSessionId = `cs_demo_reef10_redeemed_${shopId}`;
  const [insertedCheckout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      shopId,
      tripId: booking.tripId,
      status: "completed",
      stripeAccountId: "acct_demo",
      stripeSessionId,
      customerEmail: source.email,
      dealId: reef10.id,
      promoCode: reef10.code,
      appliedDiscountPercent: reef10.discountPercent,
      discountOffCents: source.amountCents - settledTotalCents,
      currency: "usd",
      amountPerDiverCents: source.amountCents,
      totalCents: source.amountCents,
      settledTotalCents,
      expiresAt: at(-1, 10),
      completedAt: at(-2, 11),
      createdAt: at(-2, 10),
    })
    .onConflictDoNothing({ target: checkoutsOfEitherPurpose.stripeSessionId })
    .returning();
  const checkout =
    insertedCheckout ??
    (
      await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.stripeSessionId, stripeSessionId))
    )[0];
  if (!checkout) throw new Error("seedPromos: redeemed checkout missing after insert");

  await db
    .insert(checkoutBookingsOfEitherPurpose)
    .values({ shopId, checkoutId: checkout.id, bookingId: booking.id })
    .onConflictDoNothing();
}

/** Seed promo configuration and its representative redemption atomically. */
export async function seedPromos(
  db: DbExecutor,
  shopId: string,
  booking: { id: string; tripId: string } | undefined,
): Promise<void> {
  await db.transaction((tx) => seedPromosInTransaction(tx, shopId, booking));
}
