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
import { sourcesThatPaidSeat } from "@/db/money/seat-checkouts";
import type { BookingPayment, PaymentEventOperation } from "@/db/schema";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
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
  const paidBy = await sourcesThatPaidSeat(tx, shopId, bookingId);
  if (paidBy.checkouts.length + paidBy.invoiceIds.length < 2) {
    const paying = paidBy.checkouts.find((checkout) => checkout.stripeSessionId === providerRef);
    return {
      refundCents: amountCents,
      providerRef,
      checkoutId: paying?.id ?? null, // mutation-ok: an id is never empty, so ?? and || agree
      stillHeld: null,
    };
  }
  const holding: (StillHeld & { checkoutId: string })[] = [];
  for (const checkout of paidBy.checkouts) {
    const heldCents = await heldForSeatByCheckout(tx, {
      shopId,
      bookingId,
      checkoutId: checkout.id,
    });
    if (heldCents) {
      holding.push({
        amountCents: heldCents,
        providerRef: checkout.stripeSessionId,
        checkoutId: checkout.id,
      });
    }
  }
  if (holding.reduce((sum, source) => sum + source.amountCents, 0) !== amountCents) return null;
  const next = holding.find((source) => source.providerRef === providerRef) ?? holding[0]; // mutation-ok: a found source is an object, so ?? and || agree
  if (!next) return null; // mutation-ok: what is held added up to the seat, so there is a source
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
      await setSeatSource(tx, {
        source: plan.checkoutId
          ? { from: { checkoutId: plan.checkoutId }, gaveBack: plan.refundCents }
          : { from: "decision" },
        shopId: input.shopId,
        bookingId: input.bookingId,
        status: plan.stillHeld ? "partly_refunded" : "refunded",
        amountCents: plan.stillHeld?.amountCents ?? 0, // mutation-ok: a refunded seat is stored as 0 whatever is passed
        currency: plan.currency,
        provider: "stripe",
        providerRef: plan.stillHeld?.providerRef ?? result.refundId ?? plan.providerRef,
        note: entry.note,
        operation: entry.operation,
      });
      // After the seat, never before it: the seat-then-checkout order.
      await countCheckoutRefund(tx, plan, input.bookingId);
    });
    await resolvePaymentOperation(db, intent.id, { status: "succeeded" });
    refundedCents += plan.refundCents;
    if (!plan.stillHeld) return { status: "refunded", amountCents: refundedCents };
  }
}
