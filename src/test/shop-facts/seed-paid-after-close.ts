import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  includingDeleted,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";

/**
 * A diver paid on a checkout DiveDay had already closed: the
 * money waits on the Orders index as owed back, with a Refund.
 */
export async function seedPaidAfterClose(db: AppDb, shopId: string, now: Date): Promise<void> {
  const [lateSeat] = await db
    .select({ id: bookings.id, tripId: bookings.tripId })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(eq(bookings.shopId, shopId), seatNotCancelled, eq(tripsWithDeleted.status, "scheduled")),
    )
    .orderBy(tripsWithDeleted.startsAt, bookings.createdAt)
    .limit(1);
  if (lateSeat) {
    const [lateCheckout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shopId,
        tripId: lateSeat.tripId,
        status: "expired",
        stripeAccountId: "acct_e2e_late",
        stripeSessionId: "cs_e2e_paid_after_close",
        currency: "usd",
        amountPerDiverCents: 14_500,
        totalCents: 14_500,
        paidAfterCloseAt: now,
        paidAfterCloseCents: 14_500,
      })
      .onConflictDoNothing()
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (lateCheckout) {
      await db
        .insert(checkoutBookingsOfEitherPurpose)
        .values({ shopId: shopId, checkoutId: lateCheckout.id, bookingId: lateSeat.id });
    }
  }
}
