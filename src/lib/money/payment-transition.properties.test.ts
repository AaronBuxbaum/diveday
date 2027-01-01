/**
 * Properties of `paymentTransitionRefusal` (src/lib/money/payment-transition.ts): a
 * payment status only moves forward under provider reconciliation.
 * That the locked writer does what this function says, for every pair, is
 * src/db/money/payments.test.ts ("agrees with the transition rule for every pair").
 */
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { type PaymentStatus, paymentStatus } from "@/db/schema";
import { property } from "@/test/property";
import {
  type CurrentPayment,
  FINAL_PAYMENT_STATUSES,
  isFinalPaymentStatus,
  type PaymentMove,
  type PaymentWriter,
  paymentTransitionAllowed,
  paymentTransitionRefusal,
} from "./payment-transition";

const arbStatus = fc.constantFrom<PaymentStatus>(...paymentStatus.enumValues);
const arbProvider = fc.constantFrom<string | null>(null, "stripe", "cash");
const arbWriter = fc.constantFrom<PaymentWriter>("provider", "hand");
const arbCurrent: fc.Arbitrary<CurrentPayment> = fc.record({
  status: arbStatus,
  provider: arbProvider,
  alsoByHand: fc.boolean(),
});
const arbMove: fc.Arbitrary<PaymentMove> = fc.record({
  status: arbStatus,
  takesNewMoney: fc.option(fc.boolean(), { nil: undefined }),
});
const isNewHandReceiptAfterRefund = (
  current: CurrentPayment,
  next: PaymentMove,
  by: PaymentWriter,
) =>
  by === "hand" &&
  current.status === "refunded" &&
  next.takesNewMoney === true &&
  (next.status === "paid" || next.status === "deposit_paid");

describe("paymentTransitionRefusal", () => {
  /** Refunded and waived are the final statuses, and both exist in the schema. */
  property("the final statuses are refunded and waived", [arbStatus], (status) => {
    expect(isFinalPaymentStatus(status)).toBe(status === "refunded" || status === "waived");
    expect([...FINAL_PAYMENT_STATUSES].every((s) => paymentStatus.enumValues.includes(s))).toBe(
      true,
    );
  });

  property(
    "no move out of a final status to a non-final one is allowed but a new hand receipt after a refund",
    [arbCurrent, arbMove, arbWriter],
    (current, next, by) => {
      fc.pre(isFinalPaymentStatus(current.status) && !isFinalPaymentStatus(next.status));
      expect(paymentTransitionRefusal(current, next, by)).toBe(
        isNewHandReceiptAfterRefund(current, next, by) ? null : "final",
      );
    },
  );

  property(
    "a refunded seat takes new money by hand into paid or deposit paid, and nothing else",
    [arbProvider, fc.boolean(), arbMove],
    (provider, alsoByHand, next) => {
      fc.pre(!isFinalPaymentStatus(next.status));
      const allowed = paymentTransitionAllowed(
        { status: "refunded", provider, alsoByHand },
        next,
        "hand",
      );
      expect(allowed).toBe(
        next.takesNewMoney === true && (next.status === "paid" || next.status === "deposit_paid"),
      );
      expect(
        paymentTransitionAllowed({ status: "waived", provider, alsoByHand: false }, next, "hand"),
      ).toBe(false);
      expect(
        paymentTransitionAllowed(
          { status: "refunded", provider, alsoByHand: false },
          next,
          "provider",
        ),
      ).toBe(false);
    },
  );

  /** A refund or a waive is allowed from anywhere, a first write from nothing. */
  property(
    "every status can reach a final one, and anything follows no payment",
    [fc.option(arbCurrent, { nil: null }), arbMove, arbWriter],
    (current, next, by) => {
      fc.pre(current === null || isFinalPaymentStatus(next.status));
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
    [arbProvider, fc.boolean(), arbMove, arbWriter],
    (provider, alsoByHand, next, by) => {
      fc.pre(!isFinalPaymentStatus(next.status));
      const heldByAReceipt = provider === "stripe" || alsoByHand;
      expect(
        paymentTransitionRefusal({ status: "partly_refunded", provider, alsoByHand }, next, by),
      ).toBe(heldByAReceipt && by === "provider" ? "partly_refunded" : null);
    },
  );

  /** Refusals are exactly those two cases: everything else moves. */
  property(
    "an unpaid, deposit-paid or paid booking accepts any status",
    [arbProvider, fc.boolean(), arbMove, arbWriter],
    (provider, alsoByHand, next, by) => {
      for (const status of ["unpaid", "deposit_paid", "paid"] as const) {
        expect(paymentTransitionAllowed({ status, provider, alsoByHand }, next, by)).toBe(true);
      }
    },
  );

  /** Allowed is the absence of a refusal, never a second opinion. */
  property(
    "allowed means no refusal",
    [fc.option(arbCurrent), arbMove, arbWriter],
    (current, next, by) => {
      expect(paymentTransitionAllowed(current, next, by)).toBe(
        paymentTransitionRefusal(current, next, by) === null,
      );
    },
  );
});
