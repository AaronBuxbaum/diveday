import { and, eq, inArray } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction } from "@/db/client";
import { heldForSeatByCheckout } from "@/db/money/checkout-shares";
import {
  idempotencyKeyFor,
  markPaymentOperationUnanswered,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
} from "@/db/money/payment-operations";
import { setSeatSource } from "@/db/money/payments";
import { takeRefundOffSeat } from "@/db/money/seat-give-back";
import { heldOnSeat } from "@/db/money/seat-sources";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import type { BookingPayment, PaymentEventOperation } from "@/db/schema";
import { fareCheckouts } from "@/db/schema";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { isUuid } from "@/lib/platform/uuid";
import {
  type BookingRefundDecision,
  claimBookingRefund,
  countCheckoutRefund,
  lockCheckout,
} from "./refund-claim";

export type SeatRefundSource = {
  refundCents: number;
  providerRef: string;
  checkoutId: string | null;
  /** The other checkout's session, which the seat names once this one is given back. */
  pointsNextAt: string | null;
};

/**
 * The next Stripe charge to give back for this seat. A deposit and its balance are two charges, and Stripe refuses more
 * than one charge took (ADR 20260721-deposit-cancellation-policy). Null when what each still holds does not add up to
 * what the seat holds: a person decides.
 */
export async function nextSourceToRefund(
  tx: AppTransaction,
  payment: BookingPayment & { providerRef: string; amountCents: number },
): Promise<SeatRefundSource | null> {
  const { shopId, bookingId, providerRef, amountCents } = payment;
  const held = [...(await heldOnSeat(tx, { shopId, bookingId }))].filter(([, cents]) => cents > 0);
  const sessions = await sessionsOfCheckouts(
    tx,
    shopId,
    held.map(([source]) => source),
  );
  const holding: { checkoutId: string; providerRef: string; amountCents: number }[] = [];
  for (const [checkoutId, onSeatCents] of held) {
    const stripeSessionId = sessions.get(checkoutId);
    if (!stripeSessionId) continue;
    const onChargeCents = await heldForSeatByCheckout(tx, { shopId, bookingId, checkoutId });
    holding.push({
      checkoutId,
      providerRef: stripeSessionId,
      amountCents: Math.min(onSeatCents, onChargeCents),
    });
  }
  const named = holding.filter((source) => source.providerRef === providerRef);
  const [next] = [...named, ...holding];
  if (held.length < 2)
    return next
      ? {
          refundCents: amountCents,
          providerRef: next.providerRef,
          checkoutId: next.checkoutId,
          pointsNextAt: null,
        }
      : { refundCents: amountCents, providerRef, checkoutId: null, pointsNextAt: null };
  const addsUp = holding.reduce((sum, source) => sum + source.amountCents, 0) === amountCents;
  const other = holding.find((source) => source !== next);
  if (!next || !other || !addsUp) return null;
  return {
    refundCents: next.amountCents,
    providerRef: next.providerRef,
    checkoutId: next.checkoutId,
    pointsNextAt: other.providerRef,
  };
}

async function sessionsOfCheckouts(tx: AppTransaction, shopId: string, sources: string[]) {
  const checkouts = await tx
    .select({ id: fareCheckouts.id, stripeSessionId: fareCheckouts.stripeSessionId })
    .from(fareCheckouts)
    .where(
      and(eq(fareCheckouts.shopId, shopId), inArray(fareCheckouts.id, sources.filter(isUuid))),
    );
  return new Map(checkouts.map((checkout) => [checkout.id, checkout.stripeSessionId]));
}

/**
 * How a seat whose money is owed back gets it: a plan to reverse its next Stripe charge, or why staff return it by hand.
 * A counter mark is owed a refund too, commonly with no recorded amount, so it is never dropped as "unpaid".
 */
export async function sendBackToCard(
  tx: AppTransaction,
  payment: BookingPayment,
): Promise<
  BookingRefundDecision<{
    status: "manual";
    reason: "not_stripe" | "not_connected" | "not_refundable";
  }>
> {
  const { provider, providerRef, amountCents, currency } = payment;
  if (provider !== "stripe" || !providerRef) {
    return { proceed: false, outcome: { status: "manual", reason: "not_stripe" } };
  }
  if (!amountCents) {
    return { proceed: false, outcome: { status: "manual", reason: "not_refundable" } };
  }
  const account = await getShopStripeAccount(tx, payment.shopId);
  if (!account || !canAcceptPayments(account)) {
    return { proceed: false, outcome: { status: "manual", reason: "not_connected" } };
  }
  const source = await nextSourceToRefund(tx, { ...payment, providerRef, amountCents });
  if (!source) {
    return { proceed: false, outcome: { status: "manual", reason: "not_refundable" } };
  }
  const { stripeAccountId } = account;
  return { proceed: true, plan: { ...source, stripeAccountId, currency } };
}

export type SeatRefundResult =
  | { status: "refunded"; amountCents: number }
  | { status: "manual"; reason: "not_connected" | "not_refundable" }
  | { status: "in_progress" | "needs_reconciliation" | "failed" };

/**
 * Gives a seat's money back, one Stripe charge at a time. Each charge has its own claim, intent and entry, so a second
 * charge that fails leaves the seat `partly_refunded` at exactly what the shop still holds, and a retry takes only that.
 */
export async function refundSeat<Outcome extends { status: string }>(
  db: AppDb,
  input: { shopId: string; bookingId: string; staleBefore?: Date },
  decide: (
    tx: AppTransaction,
    payment: BookingPayment | null,
  ) => Promise<BookingRefundDecision<Outcome>>,
  entry: { note: string; operation: PaymentEventOperation },
  checkout: CheckoutProvider,
): Promise<Outcome | SeatRefundResult> {
  let refundedCents = 0;
  for (;;) {
    // The decision and the intent (its Idempotency-Key) are made inside the booking's lock, so a
    // second concurrent cancel is refused locally; a distinct refund still gets a key of its own.
    const claim = await claimBookingRefund<Outcome>(db, input, decide);
    if (claim.status === "refused") return claim.outcome;
    if (claim.status === "not_found") return { status: "failed" };
    if (claim.status !== "claimed") return { status: claim.status };
    const { intent, plan } = claim;

    const result = await checkout.refundCheckoutSession(
      plan.stripeAccountId,
      plan.providerRef,
      idempotencyKeyFor(intent.id),
      plan.refundCents,
    );
    if (result.status !== "refunded") {
      // Resolved `failed` only when Stripe answered *and* said no. A call that got no answer stays
      // `started`, marked unanswered, because the reversal may exist: `claimBookingRefund` refuses on
      // it and the stuck-payment read (`src/db/platform/unfinished.ts`) shows it to a human.
      if (result.status === "unanswered") {
        await markPaymentOperationUnanswered(db, intent.id);
        return { status: "needs_reconciliation" };
      }
      await resolvePaymentOperation(db, intent.id, {
        status: "failed",
        errorMessage: result.status,
      });
      if (result.status === "not_refundable") return { status: "manual", reason: "not_refundable" };
      if (result.status === "not_configured") return { status: "manual", reason: "not_connected" };
      return { status: "failed" };
    }
    // Durable the moment Stripe confirms the refund exists — before the
    // local payment-row update below that could still fail (CR-005).
    if (result.refundId) await recordPaymentOperationStripeObject(db, intent.id, result.refundId);
    await db.transaction(async (tx) => {
      await lockSeatsInOrder(tx, [input.bookingId]);
      if (plan.checkoutId) await lockCheckout(tx, input.shopId, plan.checkoutId);
      // An entry of its own: the capture this reverses stays in the
      // booking's entries (ADR 20260803-booking-payment-events).
      const seat = { shopId: input.shopId, bookingId: input.bookingId, ...entry };
      const providerRef = plan.pointsNextAt ?? result.refundId ?? plan.providerRef;
      if (plan.checkoutId) {
        await takeRefundOffSeat(tx, {
          ...seat,
          from: { checkoutId: plan.checkoutId },
          cents: plan.refundCents,
          pointsAt: { provider: "stripe", providerRef },
        });
      } else {
        await setSeatSource(tx, {
          ...seat,
          source: { from: "decision" },
          status: "refunded",
          currency: plan.currency,
          provider: "stripe",
          providerRef,
        });
      }
      // After the seat, never before it: the seat-then-checkout order.
      await countCheckoutRefund(tx, plan, input.bookingId);
    });
    await resolvePaymentOperation(db, intent.id, { status: "succeeded" });
    refundedCents += plan.refundCents;
    if (!plan.pointsNextAt) return { status: "refunded", amountCents: refundedCents };
  }
}
