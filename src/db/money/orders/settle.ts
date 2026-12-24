import { and, eq, gt, isNull, sum } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { grantPackageEntitlementsForPaidOrder } from "@/db/money/dive-packages";
import {
  finishRefundedSettlementHolds,
  hasUndrawnSettlementHold,
} from "@/db/money/payment-operations";
import { getBookingPayment, setBookingPaymentIfNotFinal, setSeatSource } from "@/db/money/payments";
import { heldOnOtherSources } from "@/db/money/seat-checkouts";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { Order, OrderStatus, PaymentEventOperation } from "@/db/schema";
import { orders, stripeRefundFailures } from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { orderTransitionAllowed } from "@/lib/money/order-transition";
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
  /** Write nothing unless the locked row is still a Stripe invoice: a counter claim since the caller's read wins. */
  onlyStripeInvoice?: boolean;
};

type OrderPatch = OrderPatchFields &
  (
    | { status: OrderStatus; reverseCents?: never; refundedTotalCents?: never }
    | {
        status?: never;
        /**
         * Minor units coming back on this refund, applied as a delta to the locked row, never an absolute from the caller's
         * snapshot: `refundOrder` calls Stripe after committing its claim, so two refunds would otherwise erase one another.
         * The status is derived here for the same reason.
         */
        reverseCents: number;
        refundedTotalCents?: never;
      }
    | {
        status?: never;
        reverseCents?: never;
        /**
         * Stripe's cumulative reversed total from `charge.refunded` (ADR 20261009-stripe-reversals-reach-diveday), applied
         * as an upward-only delta: DiveDay's own refunds and older events add nothing.
         */
        refundedTotalCents: number;
        /** When Stripe's total was taken; failures recorded after it come off, read under the order's lock. */
        refundedTotalAsOf?: Date;
      }
  );

async function takeRefundOffSeat(
  tx: AppTransaction,
  order: Order & { bookingId: string },
  refund: { gaveBack: number; operation: PaymentEventOperation },
) {
  await lockSeatsInOrder(tx, [order.bookingId]);
  // `amountCents` is what the shop still holds; `partly_refunded` still clears the boarding gate (`PAYMENT_CLEARED`).
  const currentSeat = await getBookingPayment(tx, order.shopId, order.bookingId);
  const manualHeldCents = currentSeat?.provider === "mixed" ? currentSeat.manualHeldCents : 0;
  const { heldCents } = await heldOnOtherSources(tx, order.shopId, order.bookingId, {
    orderId: order.id,
  });
  const stillHeldCents = manualHeldCents + heldCents;
  await setSeatSource(tx, {
    source: { from: { orderId: order.id }, gaveBack: refund.gaveBack },
    shopId: order.shopId,
    bookingId: order.bookingId,
    status: order.status === "refunded" && stillHeldCents === 0 ? "refunded" : "partly_refunded",
    amountCents: order.amountPaidCents + stillHeldCents,
    manualHeldCents,
    method: manualHeldCents > 0 ? (currentSeat?.method ?? null) : null,
    currency: order.currency,
    provider: manualHeldCents > 0 ? "mixed" : "stripe",
    providerRef: order.stripeInvoiceId,
    operation: refund.operation,
  });
}

/** How much of the money still held this patch gives back, resolved against the locked row, or null for no refund. */
async function reversedCentsOf(
  tx: AppTransaction,
  current: Order,
  patch: OrderPatch,
): Promise<number | null> {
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
  return requestedReverseCents === undefined
    ? null
    : Math.min(requestedReverseCents, current.amountPaidCents);
}

/** What is left of one part of the order after the same share of it goes back as of the whole. */
function leftAfterReversal(partCents: number, reversedCents: number, amountPaidCents: number) {
  if (amountPaidCents <= 0) return 0;
  const reversedPart = Math.round((partCents * Math.max(0, reversedCents)) / amountPaidCents);
  return Math.max(0, partCents - Math.min(partCents, reversedPart));
}

/** Carry a paid or refunded order to its booking's payment, and grant what a paid order bought. */
async function applyOrderToSeat(
  tx: AppTransaction,
  updated: Order,
  refund: { reversedCents: number | null; operation: OrderPatch["refundOperation"] },
): Promise<void> {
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
    if (!(await hasUndrawnSettlementHold(tx, updated.shopId, { orderId: updated.id }))) {
      await takeRefundOffSeat(
        tx,
        { ...updated, bookingId: updated.bookingId },
        { gaveBack: refund.reversedCents ?? 0, operation: refund.operation ?? "order_refunded" },
      );
    }
    await finishRefundedSettlementHolds(
      tx,
      updated.shopId,
      { orderId: updated.id },
      updated.refundedCents,
    );
  }
  if (updated.status === "paid") {
    await grantPackageEntitlementsForPaidOrder(tx, {
      shopId: updated.shopId,
      orderId: updated.id,
      purchasedAt: updated.paidAt ?? undefined,
    });
  }
}

/** Tell the shop's integrations what the order became. */
async function announceOrderUpdate(
  tx: AppTransaction,
  updated: Order,
  reversedCents: number | null,
): Promise<void> {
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
}

/**
 * Apply a status/amount change and cascade a payment to the booking in one transaction, re-reading the order
 * `FOR UPDATE` so a replayed webhook serializes. Refuses transitions outside `orderTransitionAllowed`. Re-applies
 * the cascade for "paid"/"refunded" so a replay self-heals (CR-004); a refunded or waived booking never regresses.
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

    const reversedCents = await reversedCentsOf(tx, current, patch);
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
        : leftAfterReversal(current.taxCents, reversedCents, current.amountPaidCents);

    // Prorate the pass-through fee like tax: it is a third party's money, and the monthly report subtracts it in full.
    const passThroughCents =
      reversedCents === null
        ? current.passThroughCents
        : leftAfterReversal(current.passThroughCents, reversedCents, current.amountPaidCents);

    if (!orderTransitionAllowed(current.status, status, "invoice")) {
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
        // Stamped on the first reversal, partial or not, so a partly refunded order never reads as untouched.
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

    await applyOrderToSeat(tx, updated, { reversedCents, operation: patch.refundOperation });
    await announceOrderUpdate(tx, updated, reversedCents);
    return updated;
  });
}

/**
 * Whether a webhook's `account` matches the row's `stripeAccountId` (security review). Ids are globally unique,
 * so this should never disagree; `undefined` opts out.
 */
function accountMatches(
  expectedAccountId: string | undefined,
  rowAccountId: string | null,
): boolean {
  return expectedAccountId === undefined || expectedAccountId === rowAccountId;
}

/**
 * What `invoice.paid` did: `settled`; `counter` (counter money, which this echo may finish); `deferred` (a counter
 * claim is in flight, so Stripe redelivers); `not_found` (no such order, or another account's).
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

/** Record which PaymentIntent paid the invoice, the handle later reversal events carry (ADR 20261009-stripe-reversals-reach-diveday); write-once. */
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
 * A dashboard refund's effect: `refunded`; `already_recorded`; `not_settled` (`invoice.paid` not handled yet, so
 * Stripe redelivers); `not_paid` (void).
 */
export type ExternalOrderRefundOutcome =
  | { status: "refunded"; order: Order }
  | { status: "already_recorded" | "not_settled" | "not_paid" };

/** Refund failures this order recorded after `asOf`, in cents. */
async function refundFailuresSince(tx: DbExecutor, orderId: string, asOf: Date): Promise<number> {
  const [row] = await tx
    .select({ failed: sum(stripeRefundFailures.amountCents) })
    .from(stripeRefundFailures)
    .where(and(eq(stripeRefundFailures.orderId, orderId), gt(stripeRefundFailures.failedAt, asOf)));
  return Number(row?.failed ?? 0);
}

/** Raise the refunded total to Stripe's through `applyOrderUpdate`, so balance, seat, Reports and integrations move together. */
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

/** Resend an open invoice's email (Today's "resend invoice"); never creates one, and re-checks status against a stale page. */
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
  // A refunded order refreshes only its links: Stripe leaves the invoice `paid` with the full `amount_paid`, which would be an illegal transition and would undo the refund's balance.
  const refundState = order.status === "partly_refunded" || order.status === "refunded";
  return applyOrderUpdate(db, order, {
    status: refundState ? order.status : mapStripeStatus(result.invoice.status),
    ...(refundState ? {} : { amountPaidCents: result.invoice.amountPaidCents }),
    ...(refundState ? {} : { taxCents: result.invoice.taxCents }),
    hostedInvoiceUrl: result.invoice.hostedInvoiceUrl,
    invoicePdfUrl: result.invoice.invoicePdfUrl,
  });
}
