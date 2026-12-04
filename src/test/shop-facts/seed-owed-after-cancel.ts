import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "../../db/client";
import { bookingPayments, bookings } from "../../db/schema/index";
import { markCancellationRefundOwed } from "../../features/money/owed-cancellation-refunds";

/** A diver who canceled a seat paid at the counter, owed the money back, on the Orders card. */
export async function seedOwedAfterCancel(db: AppDb, shopId: string): Promise<void> {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(bookingPayments, eq(bookingPayments.bookingId, bookings.id))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.status, "booked"),
        inArray(bookingPayments.status, ["paid", "deposit_paid"]),
      ),
    )
    .orderBy(bookings.createdAt)
    .limit(1);
  if (!seat) return;
  await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, seat.id));
  await markCancellationRefundOwed(db, {
    shopId,
    bookingId: seat.id,
    reason: "counter_payment",
    by: "diver",
  });
}
