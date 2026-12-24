import { and, desc, eq, inArray } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { capRefundsToSeats, countRefundToSeat } from "@/db/money/checkout-shares";
import { recordCheckoutCollection, recordOrderCollection } from "@/db/money/collection-ledger";
import {
  hasUndrawnSettlementHold,
  REFUND_FAILURE_ATTRIBUTION,
  waitsForTheDesk,
} from "@/db/money/payment-operations";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { providerOfMoneyHeld } from "@/db/money/seat-give-back";
import { handedBackBeforeReopening, seatEntriesNewestFirst } from "@/db/money/seat-sources";
import { findStripePaymentTarget } from "@/db/money/stripe-payment-targets";
import { reverseTipRefundFailure } from "@/db/money/tip-reversals";
import type { BookingCheckout, BookingPayment, Order } from "@/db/schema/index";
import {
  bookingPaymentEvents,
  bookingPayments,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  orders,
  paymentOperationIntents,
  stripeRefundFailures,
} from "@/db/schema/index";
import type { ShopCurrency } from "@/lib/money/money";
import { orderTransitionAllowed } from "@/lib/money/order-transition";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { type ReceiptSource, statusAfterFailedRefund } from "@/lib/money/seat-source";
import { log } from "@/lib/platform/log";
import { markFailedRefundOwed } from "./owed-cancellation-refunds";

/**
 * A refund Stripe later reported failed puts the money back in the shop's balance. One transaction
 * per event; the unique refund id makes a redelivery a no-op. `refunded_cents` drops by the failed
 * amount so Stripe's cumulative figure lines up again. A dashboard refund names no seat, so none is
 * guessed at. Nothing is re-issued, and the accounting integrations are not told.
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

/** Written down so the refund's own later-delivered `charge.refunded` nets it off (`refundedTotalNetOfLaterFailures`). */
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
    // Tax and the pass-through fee come back in proportion; an order refunded to zero kept neither.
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
    if (
      // mutation-ok: a null booking matches no row, and the call inside is drilled
      current.bookingId &&
      !(await waitsForTheDesk(tx, current.shopId, { orderId: current.id }))
    ) {
      await putFailedRefundBack(tx, {
        shopId: current.shopId,
        bookingId: current.bookingId,
        from: { orderId: current.id },
        cents: reversed,
        currency: current.currency,
        provider: "stripe",
        pointsAt: current.stripeInvoiceId,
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

/** DiveDay's seat refunds name the refund as `provider_ref`; a seat written since is left alone. */
async function restoreRefundedSeat(
  tx: AppTransaction,
  checkout: BookingCheckout,
  coveredIds: string[],
  refundId: string,
  reversedCents: number,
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
  await setSeatSource(tx, {
    source: { from: { checkoutId: checkout.id }, tookBack: reversedCents },
    shopId: checkout.shopId,
    bookingId: seat.bookingId,
    status: before.status,
    amountCents: before.amountCents,
    currency: before.currency,
    provider: before.provider,
    providerRef: before.providerRef,
    operation: "refund_failed",
  });
  await markFailedRefundOwed(tx, { shopId: checkout.shopId, bookingId: seat.bookingId });
  return seat.bookingId;
}

const PAID_WITHOUT_MONEY = ["dive_package", "trip_credit"];

function takesFailedRefundBack(seat: BookingPayment): boolean {
  if (seat.provider && PAID_WITHOUT_MONEY.includes(seat.provider)) return false;
  return seat.status === "refunded" || isCapturedPaymentStatus(seat.status);
}

function gaveBackEverything(seat: BookingPayment): boolean {
  return seat.status === "refunded" && (seat.provider === "mixed" || seat.provider === "stripe");
}

async function checkoutPaidSeat(
  tx: AppTransaction,
  { shopId, bookingId }: BookingPayment,
  checkoutId: string,
): Promise<boolean> {
  const [paid] = await tx
    .select({ id: bookingPaymentEvents.id })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, bookingId),
        eq(bookingPaymentEvents.checkoutId, checkoutId),
      ),
    )
    .limit(1);
  return paid !== undefined;
}

async function putFailedRefundBack(
  tx: AppTransaction,
  back: {
    shopId: string;
    bookingId: string;
    from: ReceiptSource;
    cents: number;
    currency: ShopCurrency;
    provider: string;
    pointsAt: string | null;
  },
): Promise<void> {
  const { shopId, bookingId, from, cents, currency, provider, pointsAt } = back;
  if (await handedBackBeforeReopening(tx, { shopId, bookingId }, from)) return;
  const seat = await getBookingPayment(tx, shopId, bookingId);
  const change = { from, tookBack: cents };
  const manualHeldCents = seat?.manualHeldCents ?? 0;
  await setSeatSource(tx, {
    source: change,
    shopId,
    bookingId,
    status: statusAfterFailedRefund(
      await seatEntriesNewestFirst(tx, { shopId, bookingId }),
      change,
    ),
    manualHeldCents,
    method: manualHeldCents > 0 ? (seat?.method ?? null) : null,
    currency,
    provider: providerOfMoneyHeld({ provider }, manualHeldCents),
    providerRef: pointsAt,
    operation: "refund_failed",
  });
  await markFailedRefundOwed(tx, { shopId, bookingId });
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
      : await restoreRefundedSeat(tx, current, coveredIds, input.refund.id, reversed);
    // mutation-ok: a null booking matches no row, and the call inside is drilled
    if (bookingId) {
      await countRefundToSeat(
        tx,
        { shopId: current.shopId, bookingId, checkoutId: current.id },
        -reversed,
      );
    }
    await capRefundsToSeats(tx, current, current.refundedCents - reversed);
    if (!paidAfterClose && !bookingId && coveredIds.length === 1 && coveredIds[0]) {
      const seat = await getBookingPayment(tx, current.shopId, coveredIds[0]);
      if (
        seat &&
        takesFailedRefundBack(seat) &&
        (gaveBackEverything(seat) || (await checkoutPaidSeat(tx, seat, current.id))) &&
        !(await hasUndrawnSettlementHold(tx, current.shopId, { checkoutId: current.id }))
      ) {
        await putFailedRefundBack(tx, {
          shopId: current.shopId,
          bookingId: seat.bookingId,
          from: { checkoutId: current.id },
          cents: reversed,
          currency: seat.currency,
          provider: seat.provider ?? "stripe",
          pointsAt:
            seat.status === "refunded" || !seat.providerRef
              ? current.stripeSessionId
              : seat.providerRef,
        });
      }
    }
    if (!paidAfterClose && !bookingId && coveredIds.length > 1) {
      // The provider names no party seat, so no reverse allocation is guessed.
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
