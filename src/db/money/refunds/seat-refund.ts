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

type StillHeld = { amountCents: number; providerRef: string };

export type SeatRefundSource = {
  refundCents: number;
  providerRef: string;
  checkoutId: string | null;
  /** What the seat's other checkout still holds once this one is given back. */
  stillHeld: StillHeld | null;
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
  const holding: (StillHeld & { checkoutId: string })[] = [];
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
  if (held.length < 2) {
    return {
      refundCents: amountCents,
      providerRef: holding[0]?.providerRef ?? providerRef,
      checkoutId: holding[0]?.checkoutId ?? null, // mutation-ok: an id is never empty, so ?? and || agree
      stillHeld: null,
    };
  }
  const addsUp = holding.reduce((sum, source) => sum + source.amountCents, 0) === amountCents;
  const next = holding.find((source) => source.providerRef === providerRef) ?? holding[0]; // mutation-ok: a found source is an object, so ?? and || agree
  if (!next || !addsUp) return null;
  const other = holding.find((source) => source !== next);
  return {
    refundCents: next.amountCents,
    providerRef: next.providerRef,
    checkoutId: next.checkoutId,
    stillHeld: other
      ? { amountCents: amountCents - next.amountCents, providerRef: other.providerRef }
      : null,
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
      await lockSeatsInOrder(tx, [input.bookingId]); // mutation-ok: a row lock, tested on real Postgres by "holds the seat before the checkout"
      await lockCheckout(tx, input.shopId, plan.checkoutId); // mutation-ok: a row lock, tested on real Postgres by "writes both seats of one charge"
      // An entry of its own: the capture this reverses stays in the
      // booking's entries (ADR 20260803-booking-payment-events).
      const seat = { shopId: input.shopId, bookingId: input.bookingId, ...entry };
      const providerRef = plan.stillHeld?.providerRef ?? result.refundId ?? plan.providerRef;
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
    if (!plan.stillHeld) return { status: "refunded", amountCents: refundedCents };
  }
}
