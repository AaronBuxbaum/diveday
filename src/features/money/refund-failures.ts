import { and, desc, eq, inArray } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { recordCheckoutCollection, recordOrderCollection } from "@/db/money/collection-ledger";
import { REFUND_FAILURE_ATTRIBUTION } from "@/db/money/payment-operations";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import {
  heldOnOtherSources,
  paidAlongsidePointer,
  sourcesThatPaidSeat,
} from "@/db/money/seat-checkouts";
import { findStripePaymentTarget } from "@/db/money/stripe-payment-targets";
import { reverseTipRefundFailure } from "@/db/money/tip-reversals";
import type { BookingCheckout, BookingPayment, Order, PaymentStatus } from "@/db/schema/index";
import {
  bookingPaymentEvents,
  bookingPayments,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  orders,
  paymentOperationIntents,
  stripeRefundFailures,
} from "@/db/schema/index";
import { orderTransitionAllowed } from "@/lib/money/order-transition";
import { capturedPaymentStatuses, isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { log } from "@/lib/platform/log";

/**
 * **A refund Stripe accepted and later reported failed or canceled** (`charge.refund.updated`). The
 * card was closed, the bank returned it:
 * the money is back in the shop's Stripe balance, and the books that said it
 * went back are wrong until this runs.
 *
 * What it does, in one transaction per event:
 *
 * - writes one `stripe_refund_failures` row per Stripe refund — the unique
 *   refund id is what makes a redelivery a no-op;
 * - lowers the order's or checkout's `refunded_cents` by the failed amount, so
 *   Stripe's cumulative `amount_refunded` on the next `charge.refunded` lines
 *   up again and a new refund is recorded rather than read as already counted;
 * - an order gets its money back (`amount_paid_cents`, status, its seat's
 *   payment row); a checkout seat DiveDay refunded itself goes back to the
 *   state the trail recorded before that refund. A refund made in the Stripe
 *   dashboard names no seat, so no seat is guessed at;
 * - money captured after its checkout closed (`paid_after_close_*`) goes back
 *   on that queue, which already says it is owed.
 *
 * Nothing is re-issued: the diver shows as owed on the Orders index
 * (the failed-refund read in `src/db/platform/unfinished.ts`) until a new refund, from DiveDay or the dashboard,
 * brings `refunded_cents` back to where it stood.
 *
 * Not told to the accounting integrations: an `order.refunded` they received
 * stays booked there.
 */

export type RefundFailureInput = {
  /** The event's own `account`. */
  stripeAccountId: string;
  paymentIntentId: string;
  refund: {
    id: string;
    amountCents: number;
    currency: string;
    /** Stripe's refund status; only `failed` and `canceled` reverse anything. */
    status: string;
    failureReason: string | null;
  };
  occurredAt: Date;
};

export type RefundFailureOutcome = {
  status:
    | "reversed"
    | "already_recorded"
    /** Not `failed` or `canceled`: a pending or succeeded refund changes nothing here. */
    | "not_failed"
    /** A charge DiveDay never raised, or another account's. */
    | "not_found"
    /** DiveDay never counted this money as refunded, so there is nothing to reverse. */
    | "not_recorded";
};

const REVERSING_STATUSES = new Set(["failed", "canceled"]);

export async function recordStripeRefundFailure(
  db: DbExecutor,
  input: RefundFailureInput,
  lookup?: PaymentSourceLookup,
): Promise<RefundFailureOutcome> {
  if (!REVERSING_STATUSES.has(input.refund.status)) return { status: "not_failed" };
  if (!Number.isInteger(input.refund.amountCents) || input.refund.amountCents <= 0) {
    return { status: "not_recorded" };
  }
  const target = await findStripePaymentTarget(
    db,
    { stripeAccountId: input.stripeAccountId, paymentIntentId: input.paymentIntentId },
    lookup,
  );
  if (target.kind === "none") return { status: "not_found" };
  const outcome =
    target.kind === "order"
      ? await reverseOnOrder(db, target.order, input)
      : target.kind === "tip"
        ? await reverseTipRefundFailure(db, target.checkout, input)
        : await reverseOnCheckout(db, target.checkout, input);
  log("stripe_refund.failed_reversed", outcome.status === "reversed" ? "warn" : "info", {
    stripeAccountId: input.stripeAccountId,
    target: target.kind,
    outcome: outcome.status,
  });
  return outcome;
}

/**
 * **A failure delivered before the refund it undoes**: DiveDay
 * has not counted the refund yet, so there is nothing to reverse, but the
 * failure is written down with the refund's own amount, so the refund's own
 * `charge.refunded`, stamped earlier and delivered later, nets it off
 * (`refundedTotalNetOfLaterFailures`, src/db/money/refunds/external.ts) instead of putting
 * the failed refund on the books. Owed until the figure already held, so it
 * never shows as money owed back.
 */
async function recordFailureBeforeItsRefund(
  tx: AppTransaction,
  input: RefundFailureInput,
  target: { shopId: string; currency: string; refundedCents: number } & (
    | { orderId: string }
    | { checkoutId: string }
  ),
): Promise<void> {
  await tx.insert(stripeRefundFailures).values({
    shopId: target.shopId,
    stripeAccountId: input.stripeAccountId,
    stripeRefundId: input.refund.id,
    orderId: "orderId" in target ? target.orderId : null,
    checkoutId: "checkoutId" in target ? target.checkoutId : null,
    bookingId: null,
    amountCents: input.refund.amountCents,
    currency: input.refund.currency || target.currency,
    refundStatus: input.refund.status,
    failureReason: input.refund.failureReason,
    owedUntilRefundedCents: target.refundedCents,
    failedAt: input.occurredAt,
  });
}

async function alreadyRecorded(tx: AppTransaction, refundId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: stripeRefundFailures.id })
    .from(stripeRefundFailures)
    .where(eq(stripeRefundFailures.stripeRefundId, refundId))
    .limit(1);
  return row !== undefined;
}

function scaled(value: number, numerator: number, denominator: number): number {
  if (denominator <= 0) return value;
  return Math.max(0, Math.round((value * numerator) / denominator));
}

async function reverseOnOrder(
  db: DbExecutor,
  order: Order,
  input: RefundFailureInput,
): Promise<RefundFailureOutcome> {
  return db.transaction(async (tx): Promise<RefundFailureOutcome> => {
    const [current] = await tx.select().from(orders).where(eq(orders.id, order.id)).for("update");
    if (!current) return { status: "not_found" };
    if (await alreadyRecorded(tx, input.refund.id)) return { status: "already_recorded" };
    const reversed = Math.min(input.refund.amountCents, current.refundedCents);
    const refundedCents = current.refundedCents - reversed;
    const status = refundedCents > 0 ? "partly_refunded" : "paid";
    if (!orderTransitionAllowed(current.status, status, "refund_failed")) {
      await recordFailureBeforeItsRefund(tx, input, {
        shopId: current.shopId,
        orderId: current.id,
        currency: current.currency,
        refundedCents: current.refundedCents,
      });
      return { status: "not_recorded" };
    }

    const amountPaidCents = current.amountPaidCents + reversed;
    // A refund prorated tax and the pass-through fee down with the money; the
    // money coming back brings them back in the same proportion. An order
    // refunded to zero kept neither figure, so there is nothing to scale from.
    const restorable = current.amountPaidCents > 0;
    if (!restorable) {
      log("order.refund_failed_proration_unrecoverable", "warn", {
        shopId: current.shopId,
        orderId: current.id,
      });
    }
    await tx
      .update(orders)
      .set({
        status,
        amountPaidCents,
        refundedCents,
        taxCents: restorable
          ? scaled(current.taxCents, amountPaidCents, current.amountPaidCents)
          : current.taxCents,
        passThroughCents: restorable
          ? scaled(current.passThroughCents, amountPaidCents, current.amountPaidCents)
          : current.passThroughCents,
        refundedAt: refundedCents > 0 ? current.refundedAt : null,
        updatedAt: input.occurredAt,
      })
      .where(eq(orders.id, current.id));
    await recordOrderCollection(tx, current.shopId, current.id, true);
    if (current.bookingId) {
      const seat = await getBookingPayment(tx, current.shopId, current.bookingId);
      const manualHeldCents = seat?.provider === "mixed" ? seat.manualHeldCents : 0;
      const checkouts = await heldOnOtherSources(tx, current.shopId, current.bookingId, {
        orderId: current.id,
      });
      await setBookingPayment(tx, {
        shopId: current.shopId,
        bookingId: current.bookingId,
        status: checkouts.refundedCents > 0 ? "partly_refunded" : status,
        amountCents: amountPaidCents + manualHeldCents + checkouts.heldCents,
        manualHeldCents,
        method: manualHeldCents > 0 ? (seat?.method ?? null) : null,
        currency: current.currency,
        provider: manualHeldCents > 0 ? "mixed" : "stripe",
        providerRef: current.stripeInvoiceId,
        operation: "refund_failed",
      });
    }
    await tx.insert(stripeRefundFailures).values({
      shopId: current.shopId,
      stripeAccountId: input.stripeAccountId,
      stripeRefundId: input.refund.id,
      orderId: current.id,
      bookingId: current.bookingId,
      amountCents: reversed,
      currency: input.refund.currency || current.currency,
      refundStatus: input.refund.status,
      failureReason: input.refund.failureReason,
      owedUntilRefundedCents: current.refundedCents,
      failedAt: input.occurredAt,
    });
    return { status: "reversed" };
  });
}

/**
 * The seat a DiveDay refund of this checkout wrote, back to the state the
 * trail recorded just before it. DiveDay's own seat refunds name the refund
 * as the payment row's `provider_ref`; a seat written since (anything else
 * there now) is left alone.
 */
async function restoreRefundedSeat(
  tx: AppTransaction,
  checkout: BookingCheckout,
  coveredIds: string[],
  refundId: string,
): Promise<string | null> {
  if (coveredIds.length === 0) return null;
  const [seat] = await tx
    .select()
    .from(bookingPayments)
    .where(
      and(
        eq(bookingPayments.shopId, checkout.shopId),
        inArray(bookingPayments.bookingId, coveredIds),
        eq(bookingPayments.providerRef, refundId),
      ),
    )
    .limit(1);
  if (!seat) return null;
  const trail = await tx
    .select()
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, checkout.shopId),
        eq(bookingPaymentEvents.bookingId, seat.bookingId),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq))
    .limit(50);
  const refundAt = trail.findIndex((event) => event.providerRef === refundId);
  const before = refundAt === -1 ? undefined : trail[refundAt + 1];
  if (!before || !isCapturedPaymentStatus(before.status)) return null;
  await setBookingPayment(tx, {
    shopId: checkout.shopId,
    bookingId: seat.bookingId,
    status: before.status,
    amountCents: before.amountCents,
    currency: before.currency,
    provider: before.provider,
    providerRef: before.providerRef,
    operation: "refund_failed",
  });
  return seat.bookingId;
}

async function largestHolding(tx: AppTransaction, shopId: string, bookingId: string) {
  const [peak] = await tx
    .select({ status: bookingPaymentEvents.status, amountCents: bookingPaymentEvents.amountCents })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, bookingId),
        inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses]),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.amountCents), desc(bookingPaymentEvents.seq));
  return peak;
}

async function seatAfterFailedRefund(
  tx: AppTransaction,
  seat: BookingPayment,
  stillRefundedCents: number,
  reversedCents: number,
): Promise<{ status: PaymentStatus; amountCents: number }> {
  const amountCents = (seat.amountCents ?? 0) + reversedCents; // mutation-ok: a refunded seat holds 0, so ?? and || agree
  const peak = await largestHolding(tx, seat.shopId, seat.bookingId);
  if (stillRefundedCents === 0 && peak?.amountCents === amountCents) {
    return { status: peak.status, amountCents };
  }
  return {
    status: isCapturedPaymentStatus(seat.status) ? seat.status : "partly_refunded",
    amountCents,
  };
}

async function reverseOnCheckout(
  db: DbExecutor,
  checkout: BookingCheckout,
  input: RefundFailureInput,
): Promise<RefundFailureOutcome> {
  // A tip's failed refund is `reverseTipRefundFailure`'s; this one is a seat's.
  if (checkout.purpose !== "fare") return { status: "not_found" };
  const paidAfterClose = checkout.status === "expired" && checkout.paidAfterCloseCents !== null;
  if (checkout.status !== "completed" && !paidAfterClose) return { status: "not_found" };
  const covered = await db
    .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, checkout.shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id),
      ),
    );
  const coveredIds = covered.map((row) => row.bookingId);
  return db.transaction(async (tx): Promise<RefundFailureOutcome> => {
    await lockSeatsInOrder(tx, coveredIds);
    const [current] = await tx
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id))
      .for("update");
    if (!current) return { status: "not_found" };
    if (await alreadyRecorded(tx, input.refund.id)) return { status: "already_recorded" };
    const reversed = Math.min(input.refund.amountCents, current.refundedCents);
    if (reversed <= 0) {
      await recordFailureBeforeItsRefund(tx, input, {
        shopId: current.shopId,
        checkoutId: current.id,
        currency: current.currency,
        refundedCents: current.refundedCents,
      });
      return { status: "not_recorded" };
    }

    await tx
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: current.refundedCents - reversed })
      .where(eq(checkoutsOfEitherPurpose.id, current.id));
    await recordCheckoutCollection(tx, current.shopId, current.id, true);
    const bookingId = paidAfterClose
      ? null
      : await restoreRefundedSeat(tx, current, coveredIds, input.refund.id);
    if (!paidAfterClose && !bookingId && coveredIds.length === 1 && coveredIds[0]) {
      const seat = await getBookingPayment(tx, current.shopId, coveredIds[0]);
      const paidBy = await sourcesThatPaidSeat(tx, current.shopId, coveredIds[0]);
      if (
        seat &&
        (seat.provider === "mixed" || seat.provider === "stripe") &&
        paidAlongsidePointer(paidBy, current.id, seat.providerRef)
      ) {
        await setBookingPayment(tx, {
          shopId: current.shopId,
          bookingId: seat.bookingId,
          ...(await seatAfterFailedRefund(tx, seat, current.refundedCents - reversed, reversed)),
          manualHeldCents: seat.manualHeldCents,
          method: seat.method,
          currency: seat.currency,
          provider: seat.manualHeldCents > 0 ? "mixed" : "stripe",
          providerRef: seat.providerRef,
          operation: "refund_failed",
        });
      }
    }
    if (!paidAfterClose && !bookingId && coveredIds.length > 1) {
      // The provider names a failed refund, not the party seat(s) staff
      // attributed it to. Do not guess a reverse allocation. Preserve the
      // amount and lookup ID for staff, and block further source reversals.
      await tx.insert(paymentOperationIntents).values({
        shopId: current.shopId,
        checkoutId: current.id,
        kind: "refund",
        stripeObjectId: input.refund.id,
        amountCents: reversed,
        errorMessage: REFUND_FAILURE_ATTRIBUTION,
      });
    }
    await tx.insert(stripeRefundFailures).values({
      shopId: current.shopId,
      stripeAccountId: input.stripeAccountId,
      stripeRefundId: input.refund.id,
      checkoutId: current.id,
      bookingId,
      amountCents: reversed,
      currency: input.refund.currency || current.currency,
      refundStatus: input.refund.status,
      failureReason: input.refund.failureReason,
      owedUntilRefundedCents: current.refundedCents,
      failedAt: input.occurredAt,
    });
    return { status: "reversed" };
  });
}
