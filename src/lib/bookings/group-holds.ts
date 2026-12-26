import { capturedPaymentStatuses } from "@/lib/money/payment-source";
import type { PaymentStanding } from "@/lib/money/payment-status";
import { HOUR_MS } from "@/lib/time/clock";

/** A requested deadline never extends beyond one day or the departure itself. */
export function groupHoldDeadline(now: Date, startsAt: Date, requested?: Date): Date | null {
  const deadline = Math.min(
    now.getTime() + 24 * HOUR_MS,
    startsAt.getTime(),
    requested?.getTime() ?? Infinity,
  );
  return Number.isFinite(deadline) && deadline > now.getTime() ? new Date(deadline) : null;
}

export const SEAT_SETTLING_STATUSES = [...capturedPaymentStatuses, "waived"] as const;

export function groupSeatSettled(status: PaymentStanding | null | undefined): boolean {
  return SEAT_SETTLING_STATUSES.some((settling) => settling === status);
}

/** Undefined: ordinary checkout; null: Stripe's minimum would outlive the hold. */
export function groupHoldCheckoutDeadline(
  deadlines: readonly (Date | null)[],
  now: Date,
): Date | null | undefined {
  const held = deadlines.flatMap((time) => (time ? [time.getTime()] : []));
  if (!held.length) return undefined;
  const deadline = Math.min(...held);
  return deadline - now.getTime() >= 31 * 60 * 1000 ? new Date(deadline) : null;
}
