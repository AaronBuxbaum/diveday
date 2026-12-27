import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingOnCancellation,
  refundBookingOnShopCancellation,
} from "@/db/money/refunds";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { calledOffColumns } from "./called-off";

type Seat = { shopId: string; bookingId: string };

const ofSeat = (seat: Seat) =>
  and(eq(bookings.shopId, seat.shopId), eq(bookings.id, seat.bookingId));

async function callOffDepartureOf(db: AppDb, seat: Seat) {
  await db
    .update(tripsWithDeleted)
    .set(calledOffColumns())
    .where(
      inArray(
        tripsWithDeleted.id,
        db.select({ id: bookings.tripId }).from(bookings).where(ofSeat(seat)),
      ),
    );
}

export async function cancelThenRefund(
  ...[db, seat, checkout]: Parameters<typeof refundBookingOnCancellation>
) {
  await db.update(bookings).set({ status: "cancelled" }).where(ofSeat(seat));
  return refundBookingOnCancellation(db, seat, checkout);
}

export async function callOffThenRefund(
  ...[db, seat, checkout]: Parameters<typeof refundBookingOnShopCancellation>
) {
  await callOffDepartureOf(db, seat);
  return refundBookingOnShopCancellation(db, seat, checkout);
}

export async function callOffThenQueue(db: AppDb, seat: Seat) {
  await callOffDepartureOf(db, seat);
  return queueBookingRefundOnShopCancellation(db, seat);
}
