import { and, eq, inArray, max } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookingPaymentEvents, checkoutBookingsOfEitherPurpose, fareCheckouts } from "@/db/schema";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";

export type SeatCheckout = {
  id: string;
  stripeSessionId: string;
  refundedCents: number;
  capturedOnSeatCents: number;
};

export async function checkoutsThatPaidSeat(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<SeatCheckout[]> {
  const rows = await db
    .select({
      id: fareCheckouts.id,
      stripeSessionId: fareCheckouts.stripeSessionId,
      refundedCents: fareCheckouts.refundedCents,
      capturedOnSeatCents: max(bookingPaymentEvents.amountCents),
    })
    .from(fareCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, fareCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
      ),
    )
    .innerJoin(
      bookingPaymentEvents,
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, bookingId),
        eq(bookingPaymentEvents.providerRef, fareCheckouts.stripeSessionId),
        inArray(bookingPaymentEvents.provider, ["stripe", "mixed"]),
        inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses]),
      ),
    )
    .where(and(eq(fareCheckouts.shopId, shopId), eq(fareCheckouts.status, "completed")))
    .groupBy(fareCheckouts.id, fareCheckouts.stripeSessionId, fareCheckouts.refundedCents)
    .orderBy(fareCheckouts.id);
  return rows.map((row) => ({ ...row, capturedOnSeatCents: row.capturedOnSeatCents ?? 0 }));
}

export async function heldFromOtherCheckouts(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  checkoutId: string,
): Promise<number> {
  const paidBy = await checkoutsThatPaidSeat(db, shopId, bookingId);
  return paidBy
    .filter((checkout) => checkout.id !== checkoutId)
    .reduce(
      (held, checkout) => held + Math.max(0, checkout.capturedOnSeatCents - checkout.refundedCents),
      0,
    );
}

export function paidAlongsidePointer(
  paidBy: readonly SeatCheckout[],
  checkoutId: string,
  pointer: string | null,
): boolean {
  return (
    paidBy.some((checkout) => checkout.id === checkoutId) &&
    paidBy.some((checkout) => checkout.stripeSessionId === pointer)
  );
}
