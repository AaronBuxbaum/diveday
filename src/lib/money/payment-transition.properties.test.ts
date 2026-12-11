/**
 * Properties of `paymentTransitionRefusal` (src/lib/money/payment-transition.ts): a
 * payment status only moves forward under provider reconciliation.
 * That the locked writer does what this function says, for every pair, is
 * src/db/money/payments.test.ts ("agrees with the transition rule for every pair").
 */
import fc from "fast-check";
import { describe, expect } from "vitest";
import { type PaymentStatus, paymentStatus } from "@/db/schema";
import { property } from "@/test/property";
import {
  type CurrentPayment,
  FINAL_PAYMENT_STATUSES,
  isFinalPaymentStatus,
  type PaymentWriter,
  paymentTransitionAllowed,
  paymentTransitionRefusal,
} from "./payment-transition";

const arbStatus = fc.constantFrom<PaymentStatus>(...paymentStatus.enumValues);
const arbProvider = fc.constantFrom<string | null>(null, "stripe", "mixed");
const arbWriter = fc.constantFrom<PaymentWriter>("provider", "hand");
const arbCurrent: fc.Arbitrary<CurrentPayment> = fc.record({
  status: arbStatus,
  provider: arbProvider,
});

describe("paymentTransitionRefusal", () => {
  /** Refunded and waived are the final statuses, and both exist in the schema. */
  property("the final statuses are refunded and waived", [arbStatus], (status) => {
    expect(isFinalPaymentStatus(status)).toBe(status === "refunded" || status === "waived");
    expect([...FINAL_PAYMENT_STATUSES].every((s) => paymentStatus.enumValues.includes(s))).toBe(
      true,
    );
  });

  /** Once refunded or waived, no reconciliation writes a non-final status. */
  property(
    "no move out of a final status to a non-final one is allowed",
    [arbCurrent, arbStatus, arbWriter],
    (current, next, by) => {
      fc.pre(isFinalPaymentStatus(current.status) && !isFinalPaymentStatus(next));
      expect(paymentTransitionRefusal(current, next, by)).toBe("final");
      expect(paymentTransitionAllowed(current, next, by)).toBe(false);
    },
  );

  /** A refund or a waive is allowed from anywhere, a first write from nothing. */
  property(
    "every status can reach a final one, and anything follows no payment",
    [fc.option(arbCurrent, { nil: null }), arbStatus, arbWriter],
    (current, next, by) => {
      fc.pre(current === null || isFinalPaymentStatus(next));
      expect(paymentTransitionRefusal(current, next, by)).toBeNull();
    },
  );

  /**
   * A provider-held payment that already gave money back is not put back to
   * paid or deposit paid by an earlier event; money taken by hand is not
   * judged, since no provider event describes it.
   */
  property(
    "a partly refunded provider payment refuses every non-final status a provider writes",
    [arbProvider, arbStatus, arbWriter],
    (provider, next, by) => {
      fc.pre(!isFinalPaymentStatus(next));
      expect(paymentTransitionRefusal({ status: "partly_refunded", provider }, next, by)).toBe(
        provider === null || by === "hand" ? null : "partly_refunded",
      );
    },
  );

  /** Refusals are exactly those two cases: everything else moves. */
  property(
    "an unpaid, deposit-paid or paid booking accepts any status",
    [arbProvider, arbStatus, arbWriter],
    (provider, next, by) => {
      for (const status of ["unpaid", "deposit_paid", "paid"] as const) {
        expect(paymentTransitionAllowed({ status, provider }, next, by)).toBe(true);
      }
    },
  );

  /** Allowed is the absence of a refusal, never a second opinion. */
  property(
    "allowed means no refusal",
    [fc.option(arbCurrent), arbStatus, arbWriter],
    (current, next, by) => {
      expect(paymentTransitionAllowed(current, next, by)).toBe(
        paymentTransitionRefusal(current, next, by) === null,
      );
    },
  );
});
