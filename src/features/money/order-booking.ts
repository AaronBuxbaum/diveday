/**
 * **The booking an order was raised for, as the order page names it**. A deposit order read "Trip
 * deposit (Deposit) $54.00"
 * and nothing else: which departure, on what date, and what the seat still
 * owes were on the new-order form and lost once it was sent. This is the one
 * read that puts them back on the order.
 */
import { and, eq } from "drizzle-orm";
import { seatBalanceOwedCentsFromJoinedRow } from "@/db/bookings/seat-balance";
import type { DbExecutor } from "@/db/client";
import { paidTowardFareCents } from "@/db/money/seat-fare";
import {
  bookingPayments,
  bookings,
  courses,
  includingDeleted,
  tripsWithDeleted,
} from "@/db/schema/index";

export type OrderBookingContext = {
  bookingId: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
  /** What the seat still owes after what was collected, or null when nothing is. */
  balanceOwedCents: number | null;
};

/**
 * Shop-scoped on every table it touches: the booking, its trip, the trip's
 * course and the seat's payment row each carry `shopId`, so a booking id
 * copied from another shop's order resolves to nothing.
 */
export async function getOrderBookingContext(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<OrderBookingContext | null> {
  const [row] = await db
    .select({
      bookingId: bookings.id,
      participantType: bookings.participantType,
      trip: {
        id: tripsWithDeleted.id,
        title: tripsWithDeleted.title,
        startsAt: tripsWithDeleted.startsAt,
        priceCents: tripsWithDeleted.priceCents,
        snorkelerPriceCents: tripsWithDeleted.snorkelerPriceCents,
        riderPriceCents: tripsWithDeleted.riderPriceCents,
      },
      courseTitle: courses.title,
      coursePriceCents: courses.priceCents,
      courseELearningPriceCents: courses.eLearningPriceCents,
      paymentStatus: bookingPayments.status,
      paidTowardFareCents,
    })
    .from(bookings)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .leftJoin(courses, and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, shopId)))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  return {
    bookingId: row.bookingId,
    tripId: row.trip.id,
    tripTitle: row.trip.title,
    tripStartsAt: row.trip.startsAt,
    balanceOwedCents: seatBalanceOwedCentsFromJoinedRow(row),
  };
}
