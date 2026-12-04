/**
 * **Money a cancellation left owed**: a cancelled seat whose captured money could not go back by
 * itself. The diver was told the shop will follow up, so the seat is marked
 * (`bookings.cancellation_refund_owed_at`) and listed on Orders and Today until the money is
 * returned (by card, or marked returned by hand) or staff say the shop keeps it.
 *
 * Only a refund that needs a person marks the seat: a forfeit inside the stated window, a seat
 * with nothing captured and a refund already at Stripe never do.
 */

import { and, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { getBookingPayment, setBookingPayment } from "@/db/payments";
import {
  type CancellationRefundOutcome,
  refundBookingOnCancellation,
  refundBookingOnShopCancellation,
  type ShopCancellationRefundOutcome,
} from "@/db/refunds";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/clock";
import { isCapturedPaymentStatus } from "@/lib/payment-source";
import type { CheckoutProvider } from "@/lib/payments/checkout";

/** The cancellation outcomes that leave money with the shop and a person to decide. */
export function cancellationRefundNeedsAPerson(outcome: CancellationRefundOutcome): boolean {
  return (
    outcome.status === "manual" ||
    outcome.status === "failed" ||
    outcome.status === "needs_reconciliation" ||
    outcome.status === "no_policy"
  );
}

/** Mark a cancelled seat as owing money back, keeping the first time it became owed. */
export async function markCancellationRefundOwed(
  db: DbExecutor,
  input: { shopId: string; bookingId: string },
): Promise<void> {
  await db
    .update(bookings)
    .set({ cancellationRefundOwedAt: nowDate() })
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.id, input.bookingId),
        isNull(bookings.cancellationRefundOwedAt),
      ),
    );
}

/** Clear the mark: the money went back, or the shop keeps it. */
export async function clearCancellationRefundOwed(
  db: DbExecutor,
  input: { shopId: string; bookingId: string },
): Promise<boolean> {
  const cleared = await db
    .update(bookings)
    .set({ cancellationRefundOwedAt: null })
    .where(and(eq(bookings.shopId, input.shopId), eq(bookings.id, input.bookingId)))
    .returning({ id: bookings.id });
  return cleared.length > 0;
}

/**
 * The refund for a seat just cancelled, under the trip's window, and the mark when it needs a
 * person. A refund that throws marks the seat too: whether money went back is then unknown, and
 * the list is where a person finds out.
 */
export async function refundCancelledSeat(
  db: AppDb,
  input: { shopId: string; bookingId: string; now?: Date },
  checkout?: CheckoutProvider,
): Promise<CancellationRefundOutcome> {
  let outcome: CancellationRefundOutcome;
  try {
    outcome = await refundBookingOnCancellation(db, input, checkout);
  } catch (error) {
    await markCancellationRefundOwed(db, input);
    throw error;
  }
  if (cancellationRefundNeedsAPerson(outcome)) await markCancellationRefundOwed(db, input);
  return outcome;
}

/**
 * Staff send the whole captured amount back to the card. Clears the mark once Stripe confirms,
 * or when nothing is left to return.
 */
export async function refundOwedCancellationByCard(
  db: AppDb,
  input: { shopId: string; bookingId: string },
  checkout?: CheckoutProvider,
): Promise<ShopCancellationRefundOutcome> {
  const outcome = await refundBookingOnShopCancellation(
    db,
    { ...input, owedAfterCancel: true },
    checkout,
  );
  if (
    outcome.status === "refunded" ||
    outcome.status === "already_refunded" ||
    outcome.status === "unpaid" ||
    outcome.status === "credit_returned" ||
    outcome.status === "dive_returned"
  ) {
    await clearCancellationRefundOwed(db, input);
  }
  return outcome;
}

/** Staff gave the money back by hand (cash, the shop's own terminal): the seat reads refunded. */
export async function markOwedCancellationReturned(
  db: AppDb,
  input: { shopId: string; bookingId: string; personId: string },
): Promise<"returned" | "nothing_held"> {
  return db.transaction(async (tx) => {
    const payment = await getBookingPayment(tx, input.shopId, input.bookingId);
    if (!payment || !isCapturedPaymentStatus(payment.status)) {
      await clearCancellationRefundOwed(tx, input);
      return "nothing_held";
    }
    await setBookingPayment(tx, {
      shopId: input.shopId,
      bookingId: input.bookingId,
      status: "refunded",
      amountCents: 0,
      currency: payment.currency,
      note: "Returned by hand",
      recordedByPersonId: input.personId,
      operation: "manual_mark",
    });
    await clearCancellationRefundOwed(tx, input);
    return "returned";
  });
}
