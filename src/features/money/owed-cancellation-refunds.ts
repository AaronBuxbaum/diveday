/**
 * **Money held after a cancel** (glossary: "Owed after cancel"): a cancelled seat whose captured
 * money could not settle by itself. The seat is marked (`bookings.cancellation_refund_owed_*`)
 * with why and who cancelled, and listed on Orders and Today until the money is returned (by
 * card, or marked returned by hand) or staff say the shop keeps it.
 *
 * Two kinds (`src/lib/money/owed-after-cancel.ts`): money **owed back** (an in-window cancel that could
 * not refund by itself, or a refund that failed) and a **refund-or-keep decision** (no stated
 * window, a turned-away diver, crew who may not move money). A forfeit inside the stated window and
 * a seat with nothing captured are never marked, and a refund still at Stripe is not listed.
 */

import { and, eq, sql } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { refundAtStripe } from "@/db/money/payment-operations";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import {
  type CancellationRefundOutcome,
  refundBookingOnCancellation,
  refundBookingOnShopCancellation,
  type ShopCancellationRefundOutcome,
} from "@/db/money/refunds";
import { staffRemovedSeat } from "@/db/platform/operations";
import { bookings, paymentOperationIntents } from "@/db/schema";
import type {
  AfterDeadline,
  CancelledBy,
  OwedAfterCancelReason,
} from "@/lib/money/owed-after-cancel";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/** Why a cancellation outcome leaves money with the shop and a person to settle it; null when nothing is held. */
export function owedAfterCancelReasonOf(
  outcome: CancellationRefundOutcome,
): OwedAfterCancelReason | null {
  switch (outcome.status) {
    case "manual":
      if (outcome.reason === "not_stripe") return "counter_payment";
      if (outcome.reason === "turned_away") return "turned_away";
      return "card_not_sent";
    case "failed":
    case "needs_reconciliation":
      return "refund_failed";
    case "no_policy":
      return "no_policy";
    case "credit_returned":
    case "forfeit":
    case "in_progress":
    case "refunded":
    case "unpaid":
      return null;
  }
}

/** Mark a cancelled seat as holding money a person must settle: the newest reason, the first time and canceller. */
export async function markCancellationRefundOwed(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; reason: OwedAfterCancelReason; by: CancelledBy },
): Promise<void> {
  await db
    .update(bookings)
    .set({
      cancellationRefundOwedAt: sql`coalesce(${bookings.cancellationRefundOwedAt}, ${nowDate()})`,
      cancellationRefundOwedReason: input.reason,
      cancellationRefundOwedBy: sql`coalesce(${bookings.cancellationRefundOwedBy}, ${input.by})`,
    })
    .where(and(eq(bookings.shopId, input.shopId), eq(bookings.id, input.bookingId)));
}

export async function markFailedRefundOwed(
  db: DbExecutor,
  seat: { shopId: string; bookingId: string },
): Promise<void> {
  if (!(await seatStillCancelled(db, seat))) return;
  await markCancellationRefundOwed(db, {
    ...seat,
    reason: "refund_failed",
    by: (await staffRemovedSeat(db, seat)) ? "shop" : "diver",
  });
}

/** Clear the mark: the money went back, or the shop keeps it. */
export async function clearCancellationRefundOwed(
  db: DbExecutor,
  input: { shopId: string; bookingId: string },
): Promise<boolean> {
  const cleared = await db
    .update(bookings)
    .set({
      cancellationRefundOwedAt: null,
      cancellationRefundOwedReason: null,
      cancellationRefundOwedBy: null,
    })
    .where(and(eq(bookings.shopId, input.shopId), eq(bookings.id, input.bookingId)))
    .returning({ id: bookings.id });
  return cleared.length > 0;
}

async function clearMarkIfNothingHeld(
  db: AppDb,
  seat: { shopId: string; bookingId: string },
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await lockSeatsInOrder(tx, [seat.bookingId]);
      const payment = await getBookingPayment(tx, seat.shopId, seat.bookingId);
      if (!isCapturedPaymentStatus(payment?.status)) await clearCancellationRefundOwed(tx, seat);
    });
  } catch (error) {
    log("booking.owed_mark_not_cleared", "warn", {
      bookingId: seat.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}

/**
 * The refund for a seat just cancelled, under the trip's window, and the mark when it needs a
 * person. A refund that throws marks the seat as a failed refund: whether money went back is then
 * unknown, and the list is where a person finds out.
 */
export async function refundCancelledSeat(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    by: CancelledBy;
    afterDeadline?: AfterDeadline;
    now?: Date;
  },
  checkout?: CheckoutProvider,
): Promise<CancellationRefundOutcome> {
  const seat = { shopId: input.shopId, bookingId: input.bookingId, by: input.by };
  let outcome: CancellationRefundOutcome;
  try {
    outcome = await refundBookingOnCancellation(
      db,
      {
        shopId: input.shopId,
        bookingId: input.bookingId,
        afterDeadline: input.afterDeadline,
        now: input.now,
      },
      checkout,
    );
  } catch (error) {
    await markCancellationRefundOwed(db, { ...seat, reason: "refund_failed" });
    throw error;
  }
  const reason = owedAfterCancelReasonOf(outcome);
  if (reason) await markCancellationRefundOwed(db, { ...seat, reason });
  else await clearMarkIfNothingHeld(db, input);
  return outcome;
}

/**
 * Whether the seat is still cancelled. A row read off a page loaded before the seat went back
 * on the boat is not owed, and its buttons move no money. The mark is not asked for: a cancelled
 * seat whose refund later failed holds money with no mark, and staff may still send it back.
 */
async function seatStillCancelled(
  db: DbExecutor,
  input: { shopId: string; bookingId: string },
): Promise<boolean> {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.id, input.bookingId),
        eq(bookings.status, "cancelled"),
      ),
    )
    .limit(1);
  return seat !== undefined;
}

/**
 * Staff send the whole captured amount back to the card. Clears the mark once Stripe confirms,
 * or when nothing is left to return.
 */
export async function refundOwedCancellationByCard(
  db: AppDb,
  input: { shopId: string; bookingId: string },
  checkout?: CheckoutProvider,
): Promise<ShopCancellationRefundOutcome | { status: "not_owed" }> {
  if (!(await seatStillCancelled(db, input))) return { status: "not_owed" };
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
    await clearMarkIfNothingHeld(db, input);
  }
  return outcome;
}

async function seatRefundAtStripe(
  db: DbExecutor,
  seat: { shopId: string; bookingId: string },
): Promise<boolean> {
  const [intent] = await db
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, seat.shopId),
        eq(paymentOperationIntents.bookingId, seat.bookingId),
        refundAtStripe(),
      ),
    )
    .limit(1);
  return intent !== undefined;
}

/**
 * Staff gave the money back by hand (cash, the shop's own terminal): the seat reads refunded and
 * holds nothing, with the staffer's note in their own language.
 */
export async function markOwedCancellationReturned(
  db: AppDb,
  input: { shopId: string; bookingId: string; personId: string; note: string },
): Promise<"returned" | "nothing_held" | "in_progress"> {
  return db.transaction(async (tx) => {
    await lockSeatsInOrder(tx, [input.bookingId]);
    if (!(await seatStillCancelled(tx, input))) return "nothing_held";
    const payment = await getBookingPayment(tx, input.shopId, input.bookingId);
    if (!payment || !isCapturedPaymentStatus(payment.status)) {
      await clearCancellationRefundOwed(tx, input);
      return "nothing_held";
    }
    if (await seatRefundAtStripe(tx, input)) return "in_progress";
    await setSeatSource(tx, {
      source: { from: "decision" },
      shopId: input.shopId,
      bookingId: input.bookingId,
      status: "refunded",
      currency: payment.currency,
      note: input.note,
      recordedByPersonId: input.personId,
      operation: "manual_mark",
    });
    await clearCancellationRefundOwed(tx, input);
    return "returned";
  });
}
