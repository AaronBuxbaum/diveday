import { and, eq, gt, isNull, sum } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { grantPackageEntitlementsForPaidOrder } from "@/db/money/dive-packages";
import {
  getBookingPayment,
  setBookingPayment,
  setBookingPaymentIfNotFinal,
} from "@/db/money/payments";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { Order, OrderStatus, PaymentEventOperation } from "@/db/schema";
import { orders, stripeRefundFailures } from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import {
  enqueueVoidedOrderEvent,
  isStaleCounterClaim,
  releaseCounterClaim,
  settleCounterClaim,
} from "./counter";
import { mapStripeStatus, stripeInvoiceOf } from "./create";

/**
 * Every status transition a caller of `applyOrderUpdate` is allowed to write,
 * keyed by the order's current status. A status is always allowed to repeat
 * itself (an idempotent no-op for a duplicate delivery of the same webhook
 * event); anything not listed here is refused rather than written (security
 * review finding: a replayed or out-of-order `invoice.voided`/`invoice.paid`
 * event must never flip a `paid`/`refunded` order back, the same way
 * `voidOrder` already requires `status === "open"` for a staff-initiated void).
 * `uncollectible` is reachable only through `refreshOrderStatus`'s direct
 * Stripe read today (no webhook event drives it), but is listed here so that
 * manual refresh path stays honest about what Stripe's own invoice lifecycle
 * allows: open can still resolve to paid after being marked uncollectible.
 */
const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, ReadonlySet<OrderStatus>> = {
  open: new Set<OrderStatus>(["open", "paid", "void", "uncollectible"]),
  paid: new Set<OrderStatus>(["paid", "partly_refunded", "refunded"]),
  void: new Set<OrderStatus>(["void"]),
  uncollectible: new Set<OrderStatus>(["uncollectible", "paid", "void"]),
  // A part-refunded order still holds money, so it can be refunded again —
  // down to zero (`refunded`) or by another slice (`partly_refunded`). It can
  // never go back to plain `paid`: money left the account.
  partly_refunded: new Set<OrderStatus>(["partly_refunded", "refunded"]),
  refunded: new Set<OrderStatus>(["refunded"]),
};

type OrderPatchFields = {
  amountPaidCents?: number;
  /** Absolute Stripe-reported tax total when a provider read supplies it. */
  taxCents?: number;
  /** Absolute new running total, not a delta — see `orders.refunded_cents`. */
  refundedCents?: number;
  /** The trail code for the booking cascade of a refund; `order_refunded` when unsaid. */
  refundOperation?: PaymentEventOperation;
  hostedInvoiceUrl?: string | null;
  invoicePdfUrl?: string | null;
  /**
   * Write nothing unless the locked row is still a Stripe invoice: a counter
   * claim (`recordPaymentOnOpenOrder`) taken since the caller read it wins.
   */
  onlyStripeInvoice?: boolean;
};

type OrderPatch = OrderPatchFields &
  (
    | { status: OrderStatus; reverseCents?: never; refundedTotalCents?: never }
    | {
        status?: never;
        /**
         * Minor units coming back on **this** refund, applied as a delta against
         * the row this transaction locks — never a figure computed from a snapshot
         * the caller read earlier.
         *
         * `refundOrder` has to commit its claim before calling Stripe, so by the
         * time it knows what Stripe reversed, the snapshot it captured under the
         * claim's lock is arbitrarily old. Writing `snapshot.refundedCents + n` as
         * an absolute would make the lock here decorative: two refunds either side
         * of the five-minute stale horizon would each write from their own
         * snapshot, and the later write would erase the earlier refund from the
         * ledger — leaving `refunded_cents` understating what actually left and
         * the local over-refund check permitting more against phantom balance.
         * Given this, the status is derived here too:
         * only the locked row knows whether anything is left.
         */
        reverseCents: number;
        refundedTotalCents?: never;
      }
    | {
        status?: never;
        reverseCents?: never;
        /**
         * **Stripe's cumulative figure for everything reversed off this order's
         * charge**, from a `charge.refunded` event — the refund somebody made in
         * the Stripe dashboard (ADR 20261009-stripe-reversals-reach-diveday).
         *
         * Resolved against the locked row into a delta, `target − refunded_cents`,
         * and only ever upward: a refund DiveDay already recorded is already in
         * `refunded_cents`, so its own webhook adds nothing, and an older event
         * delivered after a newer one (a smaller cumulative) is a no-op rather
         * than a reversal of a reversal.
         */
        refundedTotalCents: number;
        /**
         * The instant Stripe's `refundedTotalCents` was taken. Each refund failure
         * this order recorded after it comes off the total, read under the
         * order's lock so a failure written concurrently is never undone.
         */
        refundedTotalAsOf?: Date;
      }
  );

/**
 * Applies a status/amount change to an order and cascades a completed
 * payment to its booking, both in one transaction so a crash between the
 * two writes can never leave the order "paid" with its booking still
 * unpaid. Re-reads the order fresh inside the transaction — under a
 * `FOR UPDATE` lock, so two concurrent callers (a replayed webhook racing
 * the original delivery) always serialize rather than both reading the same
 * stale `current` row — rather than trusting the possibly-stale `order` the
 * caller looked up. Refuses (and logs a refusal code rather than writing)
 * any transition not in {@link ALLOWED_ORDER_TRANSITIONS}, so a replayed or
 * out-of-order webhook can never move an order backward (security review
 * finding). Always re-applies the booking cascade for a "paid"/"refunded"
 * target status (not just on a transition into it) so a replay is
 * self-healing — idempotent and able to repair a booking-payment write that
 * failed after an earlier run's status update already committed (CR-004). A
 * booking already refunded or waived is never regressed back to paid by a
 * duplicate or out-of-order webhook.
 */
export async function applyOrderUpdate(
  db: DbExecutor,
  order: Order,
  patch: OrderPatch,
  /** Set `noop` when this call wrote nothing: no new refund to record, or a refused transition. */
  noop?: { noop: boolean },
): Promise<Order | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(orders).where(eq(orders.id, order.id)).for("update");
    if (!current) return null;
    if (patch.onlyStripeInvoice && current.collection !== "stripe_invoice") {
      if (noop) noop.noop = true;
      return current;
    }

    // Resolved against `current`, inside the lock. Clamped so a provider
    // reporting more than the order still holds cannot drive
    // `amount_paid_cents` through its non-negative check constraint.
    const refundedTotalCents =
      patch.refundedTotalCents !== undefined && patch.refundedTotalAsOf
        ? Math.max(
            0,
            patch.refundedTotalCents -
              (await refundFailuresSince(tx, current.id, patch.refundedTotalAsOf)),
          )
        : patch.refundedTotalCents;
    const requestedReverseCents =
      refundedTotalCents !== undefined
        ? Math.max(0, refundedTotalCents - current.refundedCents)
        : patch.reverseCents;
    const reversedCents =
      requestedReverseCents === undefined
        ? null
        : Math.min(requestedReverseCents, current.amountPaidCents);
    // Stripe's cumulative figure says nothing this row does not already hold:
    // the refund was DiveDay's own, or this is an older event arriving late.
    // Nothing to write, and no `order.refunded` to emit a second time.
    if (patch.refundedTotalCents !== undefined && reversedCents === 0) {
      if (noop) noop.noop = true;
      return current;
    }
    const remainingCents =
      reversedCents === null ? current.amountPaidCents : current.amountPaidCents - reversedCents;
    const status: OrderStatus =
      patch.status ?? (remainingCents > 0 ? "partly_refunded" : "refunded");

    const taxCents =
      reversedCents === null
        ? (patch.taxCents ?? current.taxCents)
        : current.amountPaidCents > 0
          ? Math.max(
              0,
              current.taxCents -
                Math.min(
                  current.taxCents,
                  Math.round(
                    (current.taxCents * Math.max(0, reversedCents)) / current.amountPaidCents,
                  ),
                ),
            )
          : 0;

    // The same proration as the tax above, and for a sharper reason. A
    // pass-through fee is money collected for a third party, so a refund of
    // half an order gives back half of that levy too — but `passThroughCents`
    // used to stay whole through every partial refund. The monthly report
    // subtracts it from revenue in full, so an order refunded far enough
    // subtracted a fee the shop no longer holds, and net revenue could go
    // negative on nothing but arithmetic.
    const passThroughCents =
      reversedCents === null
        ? current.passThroughCents
        : current.amountPaidCents > 0
          ? Math.max(
              0,
              current.passThroughCents -
                Math.min(
                  current.passThroughCents,
                  Math.round(
                    (current.passThroughCents * Math.max(0, reversedCents)) /
                      current.amountPaidCents,
                  ),
                ),
            )
          : 0;

    if (!ALLOWED_ORDER_TRANSITIONS[current.status].has(status)) {
      log("order.illegal_status_transition", "error", {
        orderId: current.id,
        shopId: current.shopId,
        from: current.status,
        to: status,
      });
      if (noop) noop.noop = true;
      return current;
    }

    const now = nowDate();
    const [updated] = await tx
      .update(orders)
      .set({
        status,
        amountPaidCents:
          reversedCents === null
            ? (patch.amountPaidCents ?? current.amountPaidCents)
            : remainingCents,
        taxCents,
        passThroughCents,
        refundedCents:
          reversedCents === null
            ? (patch.refundedCents ?? current.refundedCents)
            : current.refundedCents + reversedCents,
        hostedInvoiceUrl: patch.hostedInvoiceUrl ?? current.hostedInvoiceUrl,
        invoicePdfUrl: patch.invoicePdfUrl ?? current.invoicePdfUrl,
        paidAt: status === "paid" ? (current.paidAt ?? now) : current.paidAt,
        voidedAt: status === "void" ? (current.voidedAt ?? now) : current.voidedAt,
        // Stamped on the *first* money to come back, whether or not it was all
        // of it — the question this column answers is "when did this order
        // start being reversed", and a partly-refunded order with a null
        // `refunded_at` would read as untouched.
        refundedAt:
          status === "refunded" || status === "partly_refunded"
            ? (current.refundedAt ?? now)
            : current.refundedAt,
        updatedAt: now,
      })
      .where(eq(orders.id, current.id))
      .returning();
    if (!updated) return null;
    await recordOrderCollection(tx, updated.shopId, updated.id);

    if (updated.status === "paid" && updated.bookingId) {
      await setBookingPaymentIfNotFinal(tx, {
        shopId: updated.shopId,
        bookingId: updated.bookingId,
        status: "paid",
        amountCents: updated.totalCents,
        currency: updated.currency,
        provider: "stripe",
        providerRef: updated.stripeInvoiceId,
        receiptSource: { orderId: updated.id },
        operation: "order_settled",
      });
    } else if (
      (updated.status === "refunded" || updated.status === "partly_refunded") &&
      updated.bookingId
    ) {
      // `amountCents` is what the shop still holds, which is the basis a full
      // refund already wrote (zero) and the basis the revenue query sums. A
      // partial leaves the remainder there and marks the seat
      // `partly_refunded` — a state that still clears the boarding gate
      // (`PAYMENT_CLEARED`, src/lib/boarding/readiness/), because a diver who got
      // half their money back has still paid.
      const currentSeat = await getBookingPayment(tx, updated.shopId, updated.bookingId);
      const manualHeldCents = currentSeat?.provider === "mixed" ? currentSeat.manualHeldCents : 0;
      await setBookingPayment(tx, {
        shopId: updated.shopId,
        bookingId: updated.bookingId,
        status:
          updated.status === "refunded" && manualHeldCents === 0 ? "refunded" : "partly_refunded",
        amountCents: updated.amountPaidCents + manualHeldCents,
        manualHeldCents,
        method: manualHeldCents > 0 ? (currentSeat?.method ?? null) : null,
        currency: updated.currency,
        provider: manualHeldCents > 0 ? "mixed" : "stripe",
        providerRef: updated.stripeInvoiceId,
        operation: patch.refundOperation ?? "order_refunded",
      });
    }
    if (updated.status === "paid") {
      await grantPackageEntitlementsForPaidOrder(tx, {
        shopId: updated.shopId,
        orderId: updated.id,
        purchasedAt: updated.paidAt ?? undefined,
      });
    }

    if (updated.status === "paid") {
      await enqueueOrderIntegrationEvent(tx, {
        shopId: updated.shopId,
        orderId: updated.id,
        eventType: "order.paid",
        idempotencyKey: `order:${updated.id}:paid`,
        status: updated.status,
        amountPaidCents: updated.amountPaidCents,
        refundedCents: updated.refundedCents,
      });
    } else if (updated.status === "void") {
      await recordOrderCollection(tx, updated.shopId, updated.id);
      await enqueueVoidedOrderEvent(tx, updated);
    } else if (updated.status === "refunded" || updated.status === "partly_refunded") {
      await enqueueOrderIntegrationEvent(tx, {
        shopId: updated.shopId,
        orderId: updated.id,
        eventType: "order.refunded",
        idempotencyKey: `order:${updated.id}:refund:${updated.refundedCents}`,
        status: updated.status,
        amountPaidCents: updated.amountPaidCents,
        refundedCents: updated.refundedCents,
        refundCents: reversedCents ?? undefined,
      });
    }
    return updated;
  });
}

/**
 * True unless `expectedAccountId` is given and disagrees with the row's own
 * `stripeAccountId` — a webhook event's top-level `account` field crossed
 * against the connected account the matched row actually belongs to. Belt
 * and suspenders (security review finding): `stripeInvoiceId`/session ids
 * are already globally unique across every connected account, so this
 * should never actually disagree, but the mark functions otherwise trust a
 * matched-by-id row without ever checking which account the event claims to
 * be from. `undefined` passes — a caller (tests, a fixture-less internal
 * call) that doesn't supply an expected account opts out of the check
 * rather than being refused by it.
 */
function accountMatches(
  expectedAccountId: string | undefined,
  rowAccountId: string | null,
): boolean {
  return expectedAccountId === undefined || expectedAccountId === rowAccountId;
}

/**
 * What an `invoice.paid` did to the order that owns the invoice.
 *
 * - `settled` — Stripe collected it: the order is paid (or already was).
 * - `counter` — the money came over the counter (`recordPaymentOnOpenOrder`).
 *   Nothing on the event applies to it, a PaymentIntent least of all; when the
 *   event is the out-of-band echo of a claim still in flight, this finished it.
 * - `deferred` — a counter claim is in flight and this is not its echo: the
 *   diver paid online in the same moment. Stripe is about to refuse the mark
 *   and the claim will be given back, so the event waits to be delivered again.
 * - `not_found` — no order here holds this invoice, or the event's account is
 *   not the order's.
 */
export type InvoicePaidOutcome =
  | { status: "settled"; order: Order }
  | { status: "counter"; order: Order }
  | { status: "deferred" }
  | { status: "not_found" };

/** Called from the Stripe webhook: marks the order that owns this invoice paid and cascades to its booking. */
export async function applyInvoicePaid(
  db: DbExecutor,
  input: {
    stripeInvoiceId: string;
    amountPaidCents: number;
    expectedAccountId?: string;
    taxCents?: number | null;
    /** The invoice's `paid_out_of_band`: true on the echo of a counter mark. */
    paidOutOfBand?: boolean;
  },
  /** Set on the one re-read after a claim changed hands under this call. */
  reread = false,
): Promise<InvoicePaidOutcome> {
  const [found] = await db
    .select()
    .from(orders)
    .where(eq(orders.stripeInvoiceId, input.stripeInvoiceId))
    .limit(1);
  if (!found) return { status: "not_found" };
  if (!accountMatches(input.expectedAccountId, found.stripeAccountId)) {
    log("order.paid_account_mismatch", "error", {
      orderId: found.id,
      shopId: found.shopId,
      expectedAccountId: input.expectedAccountId,
      orderAccountId: found.stripeAccountId,
    });
    return { status: "not_found" };
  }
  let order = found;
  if (order.collection === "stripe_invoice") {
    const paid = await applyOrderUpdate(db, order, {
      status: "paid",
      amountPaidCents: input.amountPaidCents,
      onlyStripeInvoice: true,
      ...(input.taxCents === null || input.taxCents === undefined
        ? {}
        : { taxCents: input.taxCents }),
    });
    if (!paid) return { status: "not_found" };
    if (paid.collection === "stripe_invoice") return { status: "settled", order: paid };
    // Claimed for counter money since the read above.
    order = paid;
  }
  if (order.status !== "open") return { status: "counter", order };
  if (!input.paidOutOfBand) {
    if (reread || !isStaleCounterClaim(order, nowDate())) return { status: "deferred" };
    // The call that claimed it died before Stripe answered; Stripe says the
    // diver paid. Give the claim back and book what Stripe collected.
    await releaseCounterClaim(db, order);
    return applyInvoicePaid(db, input, true);
  }
  const finished = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(orders).where(eq(orders.id, order.id)).for("update");
    if (!current) return null;
    if (current.status !== "open" || current.collection === "stripe_invoice") return current;
    return settleCounterClaim(tx, current, current.collection);
  });
  if (!finished) return { status: "not_found" };
  if (finished.collection === "stripe_invoice") {
    // Given back in between; read once more, as Stripe money.
    return reread ? { status: "deferred" } : applyInvoicePaid(db, input, true);
  }
  return { status: "counter", order: finished };
}

/**
 * Remember which PaymentIntent paid this invoice — the one handle a later
 * `charge.refunded` or `charge.dispute.*` event carries back to the order
 * (ADR 20261009-stripe-reversals-reach-diveday). Write-once: a first answer is
 * never overwritten by a later one, and a mismatched account writes nothing.
 */
export async function recordOrderPaymentIntent(
  db: DbExecutor,
  input: { stripeInvoiceId: string; paymentIntentId: string; expectedAccountId?: string },
): Promise<boolean> {
  const rows = await db
    .update(orders)
    .set({ stripePaymentIntentId: input.paymentIntentId })
    .where(
      and(
        eq(orders.stripeInvoiceId, input.stripeInvoiceId),
        // Never a counter order, whatever the caller read: the money did not
        // come through Stripe, and the row's constraint forbids it anyway.
        eq(orders.collection, "stripe_invoice"),
        isNull(orders.stripePaymentIntentId),
        ...(input.expectedAccountId === undefined
          ? []
          : [eq(orders.stripeAccountId, input.expectedAccountId)]),
      ),
    )
    .returning({ id: orders.id });
  return rows.length > 0;
}

/**
 * What a refund made outside DiveDay did to an order.
 *
 * - `refunded` — the order now holds less, and `order.refunded` was enqueued.
 * - `already_recorded` — Stripe's figure is already in `refunded_cents`: the
 *   refund was DiveDay's own, or this is a late, older event.
 * - `not_settled` — the order is still open here, because `invoice.paid` has
 *   not been handled yet. The webhook asks Stripe to deliver again later
 *   rather than drop a refund the order cannot hold yet.
 * - `not_paid` — void: there was never money on it.
 */
export type ExternalOrderRefundOutcome =
  | { status: "refunded"; order: Order }
  | { status: "already_recorded" | "not_settled" | "not_paid" };

/**
 * Bring an order's refunded total up to what Stripe says it has reversed —
 * through the same `applyOrderUpdate` every DiveDay refund uses, so the
 * order's balance, its booking's payment row (with the
 * `stripe_dashboard_refund` trail code), Reports and the integrations'
 * `order.refunded` event all move together (ADR
 * 20261009-stripe-reversals-reach-diveday).
 */
/** Refund failures this order recorded after `asOf`, in cents. */
async function refundFailuresSince(tx: DbExecutor, orderId: string, asOf: Date): Promise<number> {
  const [row] = await tx
    .select({ failed: sum(stripeRefundFailures.amountCents) })
    .from(stripeRefundFailures)
    .where(and(eq(stripeRefundFailures.orderId, orderId), gt(stripeRefundFailures.failedAt, asOf)));
  return Number(row?.failed ?? 0);
}

export async function applyStripeRefundedTotalToOrder(
  db: DbExecutor,
  order: Order,
  refundedTotalCents: number,
  /** When Stripe's figure was taken: failures recorded since come off it. */
  asOf?: Date,
): Promise<ExternalOrderRefundOutcome> {
  if (order.status === "open" || order.status === "uncollectible") return { status: "not_settled" };
  if (order.status === "void") return { status: "not_paid" };
  const result = { noop: false };
  const updated = await applyOrderUpdate(
    db,
    order,
    {
      refundedTotalCents,
      refundedTotalAsOf: asOf,
      refundOperation: "stripe_dashboard_refund",
    },
    result,
  );
  if (!updated || result.noop) return { status: "already_recorded" };
  return { status: "refunded", order: updated };
}

export async function markOrderVoidedByInvoiceId(
  db: DbExecutor,
  stripeInvoiceId: string,
  expectedAccountId?: string,
): Promise<Order | null> {
  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.stripeInvoiceId, stripeInvoiceId))
    .limit(1);
  if (!order) return null;
  if (!accountMatches(expectedAccountId, order.stripeAccountId)) {
    log("order.voided_account_mismatch", "error", {
      orderId: order.id,
      shopId: order.shopId,
      expectedAccountId,
      orderAccountId: order.stripeAccountId,
    });
    return null;
  }
  return applyOrderUpdate(db, order, { status: "void" });
}

export async function voidOrder(
  db: DbExecutor,
  shopId: string,
  orderId: string,
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<Order | null> {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (order?.status !== "open") return null;
  // A counter order is never `open`, but the refusal is stated, not inferred.
  const invoice = stripeInvoiceOf(order);
  if (!invoice) return null;
  const result = await invoicing.voidInvoice(invoice.stripeAccountId, invoice.stripeInvoiceId);
  if (result.status !== "voided") return null;
  return applyOrderUpdate(db, order, { status: "void" });
}

export type ResendInvoiceOutcome =
  | { status: "sent" }
  | { status: "not_found" | "not_open" | "not_configured" | "failed" };

/**
 * Re-sends an already-created invoice's email — the Today queue's one-tap
 * "resend invoice" row. Never creates a new invoice: a booking with no order
 * yet (never invoiced) or one whose order already closed (paid, voided,
 * refunded) has nothing to resend, and the caller falls back to navigation
 * for those (`openOrdersForBookings` gates this
 * before the control is even rendered), but this still re-checks status
 * itself so a stale page can't resend a closed invoice.
 */
export async function resendOrderInvoice(
  db: DbExecutor,
  shopId: string,
  orderId: string,
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<ResendInvoiceOutcome> {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (!order) return { status: "not_found" };
  if (order.status !== "open") return { status: "not_open" };
  // A counter order is recorded paid, so it never reaches here as `open`; if
  // it somehow did, there is still no invoice to send, which is `not_open`.
  const invoice = stripeInvoiceOf(order);
  if (!invoice) return { status: "not_open" };
  const result = await invoicing.resendInvoice(invoice.stripeAccountId, invoice.stripeInvoiceId);
  return result.status === "sent" ? { status: "sent" } : { status: result.status };
}

/** Manual fallback for shops without the webhook configured yet: pull current status straight from Stripe. */
export async function refreshOrderStatus(
  db: DbExecutor,
  shopId: string,
  orderId: string,
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<Order | null> {
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (!order) return null;
  // Nothing at Stripe to read: the counter record is the whole truth.
  const invoice = stripeInvoiceOf(order);
  if (!invoice) return null;
  const result = await invoicing.retrieveInvoice(invoice.stripeAccountId, invoice.stripeInvoiceId);
  if (result.status !== "ok") return null;
  // **A refunded order refreshes its links and nothing else.** Stripe leaves an
  // invoice `paid` after a refund — the reversal attaches to the payment intent,
  // not the invoice, and `paid` there is terminal. So this read answers `paid`
  // for an order we know is `partly_refunded` or `refunded`, and two things
  // follow. The status is a transition `ALLOWED_ORDER_TRANSITIONS` refuses, so
  // pressing "Refresh status" logged an illegal-transition error and silently
  // dropped the URL updates it was pressed for. And `invoice.amount_paid` is
  // still the *full* figure, so honouring it would overwrite the balance the
  // refund correctly reduced.
  //
  // Both are avoided by not asking: keep the local status and balance, take
  // only the hosted links, which are the one thing Stripe is still authoritative
  // about here.
  const refundState = order.status === "partly_refunded" || order.status === "refunded";
  return applyOrderUpdate(db, order, {
    status: refundState ? order.status : mapStripeStatus(result.invoice.status),
    ...(refundState ? {} : { amountPaidCents: result.invoice.amountPaidCents }),
    ...(refundState ? {} : { taxCents: result.invoice.taxCents }),
    hostedInvoiceUrl: result.invoice.hostedInvoiceUrl,
    invoicePdfUrl: result.invoice.invoicePdfUrl,
  });
}
