import type { PaymentStatus } from "@/db/schema";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { PAYMENT_STATUS_TABLE } from "./payment-status";

export type PaymentStatusValue = PaymentStatus;

type SeatStatusHoldingMoney = {
  [Status in PaymentStatus]: (typeof PAYMENT_STATUS_TABLE)[Status]["holdsMoney"] extends true
    ? Status
    : never;
}[PaymentStatus];

/**
 * Payment states in which the shop has actually **taken money** for a seat and
 * could therefore be asked to give some back.
 *
 * Deliberately not `PAYMENT_CLEARED` (`src/lib/boarding/readiness/`), which answers a
 * different question: that set carries `waived` because a comped diver may
 * board, and a comped diver is owed nothing.
 */
export const capturedPaymentStatuses = keysOf(PAYMENT_STATUS_TABLE)
  .filter((standing) => standing !== "extras_paid")
  .filter((status): status is SeatStatusHoldingMoney => PAYMENT_STATUS_TABLE[status].holdsMoney);

export type PaymentSourceCode =
  | "online"
  | "mixed"
  | "package"
  | "credit"
  | "credit_returned"
  | "counter"
  | "waived";

/** True when the shop holds money on this seat that a refund could return. */
export function isCapturedPaymentStatus(
  status: PaymentStatusValue | null | undefined,
): status is SeatStatusHoldingMoney {
  return status != null && isOneOf(capturedPaymentStatuses, status);
}

export function goesBackToCard(payment: {
  provider: string | null;
  alsoByHand: boolean;
  providerRef: string | null;
}): boolean {
  return payment.provider === "stripe" && !payment.alsoByHand && payment.providerRef !== null;
}

/**
 * How a settled payment was taken, for the roster line. Since checkout-at-booking
 * shipped, a booking can be paid online through Stripe or marked paid by staff at
 * the counter, and the manual payment select sits right next to that state — so a
 * green "Paid" is ambiguous without saying which. Only settled states carry a
 * source code; the roster localizes that code into the staff member's locale.
 * Unpaid and refunded return null because their status label already tells the
 * whole story. `partly_refunded` counts as settled: the shop is
 * still holding money on that seat, and how it was taken is exactly what a
 * staffer deciding whether to send the rest back needs to know.
 */
export function paymentSourceLine(
  status: PaymentStatusValue | null | undefined,
  provider: string | null | undefined,
  alsoByHand: boolean,
): PaymentSourceCode | null {
  if (status === "unpaid" && provider === "trip_credit_returned") return "credit_returned";
  if (isCapturedPaymentStatus(status)) {
    if (alsoByHand) return "mixed";
    if (provider === "stripe") return "online";
    if (provider === "dive_package") return "package";
    if (provider === "trip_credit") return "credit";
    return "counter";
  }
  if (status === "waived") return "waived";
  return null;
}
