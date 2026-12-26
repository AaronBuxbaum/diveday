import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { heldOnSeats } from "@/db/money/seat-sources";
import type { BookingPayment } from "@/db/schema";
import { bookingPayments } from "@/db/schema";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";

type PaidCheckout = { id: string };

type SeatHeld = { seat: BookingPayment; heldCents: number };

export async function seatHeldFromCheckout(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  checkout: PaidCheckout,
): Promise<SeatHeld | null> {
  const [held] = await seatsHeldFromCheckouts(db, shopId, [{ bookingId, checkout }]);
  return held ?? null;
}

export async function seatsHeldFromCheckouts(
  db: DbExecutor,
  shopId: string,
  pairs: readonly { bookingId: string; checkout: PaidCheckout }[],
): Promise<(SeatHeld | null)[]> {
  if (pairs.length === 0) return [];
  const captured = await db
    .select()
    .from(bookingPayments)
    .where(
      and(
        eq(bookingPayments.shopId, shopId),
        inArray(bookingPayments.bookingId, [...new Set(pairs.map((pair) => pair.bookingId))]),
        inArray(bookingPayments.status, [...capturedPaymentStatuses]),
      ),
    );
  const seatOf = new Map(captured.map((seat) => [seat.bookingId, seat]));
  const held = await heldOnSeats(db, shopId, [...seatOf.keys()]);
  return pairs.map(({ bookingId, checkout }) => {
    const seat = seatOf.get(bookingId);
    return seat ? { seat, heldCents: held.get(bookingId)?.get(checkout.id) ?? 0 } : null;
  });
}
