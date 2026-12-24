import type { PaymentEventOperation, PaymentStatus } from "@/db/schema";

/**
 * A payment status only moves forward (`.claude/rules/domain.md`, Payments).
 *
 * This is the one place that says which status a provider reconciliation (a
 * webhook, a replayed or out-of-order event) may write over which. The locked
 * writer, `setBookingPaymentIfNotFinal` in `src/db/money/payments.ts`, asks here and
 * decides nothing of its own, so the rule can be attacked with generated pairs
 * (`payment-transition.properties.test.ts`) without copying it.
 */

/**
 * A status a provider-webhook replay must never move a booking backward out
 * of: a human already refunded it, or explicitly waived it, and a duplicate or
 * out-of-order event describing an earlier point in the payment's history must
 * not undo that (CR-004).
 */
export const FINAL_PAYMENT_STATUSES: ReadonlySet<PaymentStatus> = new Set<PaymentStatus>([
  "refunded",
  "waived",
]);

export function isFinalPaymentStatus(status: PaymentStatus): boolean {
  return FINAL_PAYMENT_STATUSES.has(status);
}

/** The part of a booking's current payment the rule reads. */
export type CurrentPayment = {
  status: PaymentStatus;
  /** `"stripe"`, `"mixed"`, or null for money taken by hand. */
  provider: string | null;
};

/**
 * Why a reconciliation write is refused:
 *
 * - `final`: the booking is refunded or waived, and the write is neither.
 * - `partly_refunded`: a provider-held payment already gave some money back,
 *   and an earlier "paid" or "deposit paid" event must not put it back.
 */
export type PaymentTransitionRefusal = "final" | "partly_refunded";

export type PaymentWriter = "provider" | "hand";

export type PaymentMove = { status: PaymentStatus; takesNewMoney?: boolean };

const STATUSES_A_NEW_RECEIPT_REACHES: ReadonlySet<PaymentStatus> = new Set<PaymentStatus>([
  "paid",
  "deposit_paid",
]);

const TAKES_NO_MONEY: ReadonlySet<PaymentEventOperation> = new Set<PaymentEventOperation>([
  "refund_failed",
  "package_released",
]);

export function receiptRefusedOnCancelledSeat(
  bookingStatus: string,
  next: PaymentStatus,
  operation: PaymentEventOperation,
) {
  return (
    bookingStatus === "cancelled" &&
    STATUSES_A_NEW_RECEIPT_REACHES.has(next) &&
    !TAKES_NO_MONEY.has(operation)
  );
}

function isNewReceiptAfterRefund(
  current: CurrentPayment,
  next: PaymentMove,
  by: PaymentWriter,
): boolean {
  return (
    by === "hand" &&
    current.status === "refunded" &&
    next.takesNewMoney === true &&
    STATUSES_A_NEW_RECEIPT_REACHES.has(next.status)
  );
}

/**
 * Why a reconciliation may not write `next` over `current`, or null when it
 * may. A final status is always allowed in: a refund or a waive ends the
 * history from anywhere, and with no payment yet anything may be written.
 */
export function paymentTransitionRefusal(
  current: CurrentPayment | null | undefined,
  next: PaymentMove,
  by: PaymentWriter,
): PaymentTransitionRefusal | null {
  if (isFinalPaymentStatus(next.status)) return null;
  if (!current) return null;
  if (isNewReceiptAfterRefund(current, next, by)) return null;
  if (isFinalPaymentStatus(current.status)) return "final";
  if (
    by === "provider" &&
    current.status === "partly_refunded" &&
    (current.provider === "stripe" || current.provider === "mixed")
  )
    return "partly_refunded";
  return null;
}

/** Whether a reconciliation may write `next` over `current`. */
export function paymentTransitionAllowed(
  current: CurrentPayment | null | undefined,
  next: PaymentMove,
  by: PaymentWriter,
): boolean {
  return paymentTransitionRefusal(current, next, by) === null;
}
