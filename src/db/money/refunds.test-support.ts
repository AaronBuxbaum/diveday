import type { CheckoutProvider, RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { nowMs } from "@/lib/time/clock";

export const REEF_PRICE_CENTS = 18_000;

/** Every refund POST the provider was asked to make, in order. */
export type RefundCall = { sessionId: string; idempotencyKey: string; amountCents?: number };

/**
 * Kept local, deliberately: unlike the shared `fakeCheckout` in
 * `src/test/fakes.ts` this is a *simulator*, not a stub. It models the ceiling
 * the real Stripe enforces — a refund is bounded by what the payment intent
 * captured, and repeat refunds against one session accumulate against that
 * ceiling — which is the whole subject of these tests (PAY-M3) and has no
 * meaning in any other file.
 */
export function fakeCheckout(
  refund: RefundCheckoutResult,
  refundCalls: RefundCall[] = [],
  /**
   * What Stripe actually captured on the session being refunded. Supplying it
   * makes this fake enforce the ceiling the real Stripe enforces: a refund is
   * bounded against the **payment intent's** captured total, never against the
   * per-diver share DiveDay recorded. One party checkout is one intent, so
   * without this the fake happily reverses more money than ever changed hands
   * and no test in this repo can catch an over-attributed party (PAY-M3).
   * Beyond the ceiling Stripe errors; the provider reports that as
   * `not_refundable`, which the domain surfaces to staff as `manual`.
   */
  capturedCents?: number,
): CheckoutProvider {
  let counter = 0;
  const reversedBySession = new Map<string, number>();
  return {
    async createCheckoutSession(request) {
      counter += 1;
      return {
        status: "created",
        stripeSessionId: `cs_${counter}`,
        stripeStatus: "open",
        paymentStatus: "unpaid",
        checkoutUrl: `https://checkout.stripe.com/c/pay/cs_${counter}`,
        amountTotalCents: request.lineItems.reduce(
          (sum, line) => sum + line.unitAmountCents * line.quantity,
          0,
        ),
        taxAmountCents: null,
        stripeCustomerId: null,
        expiresAt: new Date(nowMs() + 24 * 60 * 60 * 1000),
      };
    },
    async retrieveCheckoutSession() {
      return { status: "failed" };
    },
    async refundCheckoutSession(_accountId, stripeSessionId, idempotencyKey, amountCents) {
      refundCalls.push({ sessionId: stripeSessionId, idempotencyKey, amountCents });
      if (capturedCents !== undefined) {
        const asked = amountCents ?? capturedCents;
        const alreadyReversed = reversedBySession.get(stripeSessionId) ?? 0;
        if (alreadyReversed + asked > capturedCents) return { status: "not_refundable" };
        if (refund.status === "refunded") {
          reversedBySession.set(stripeSessionId, alreadyReversed + asked);
        }
      }
      return refund;
    },
  };
}
