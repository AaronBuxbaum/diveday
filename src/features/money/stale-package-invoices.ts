import { and, asc, eq, exists, isNull, lt, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { refreshOrderStatus, voidOrder } from "@/db/money/orders";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import { unshownOrder } from "@/db/platform/query-helpers";
import { orderLineItems, orders } from "@/db/schema/index";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { log } from "@/lib/platform/log";
import { DAY_MS } from "@/lib/time/clock";

/** The invoice is due in a day, so a week unpaid is a diver who forgot, not one still deciding. */
export const PUBLIC_PACKAGE_INVOICE_DAYS = 7;

/** At most this many voids a night; a backlog drains over the following nights. */
const SWEEP_LIMIT = 100;

/** A refusal Stripe will repeat would otherwise come back first every night and hold the batch. */
const RETRY_AFTER_DAYS = 3;

/**
 * Refusals after which an invoice is reported for a person to look at, once:
 * the cron raises it to Sentry. It is still tried after that, at the same pace.
 */
export const STALE_VOID_ALERT_AFTER = 3;

/**
 * Only `source = 'public'` package orders: a staffer's invoice is never touched, since the shop may
 * be chasing it. Each void goes through `voidOrder`; a refusal is read back from Stripe.
 */
export async function voidStalePublicPackageInvoices(
  db: AppDb,
  options: { now: Date; invoicing?: InvoicingProvider },
): Promise<{
  considered: number;
  voided: number;
  /** Stripe would not void it because it is already paid or void: recorded as Stripe has it. */
  refreshed: number;
  /** Refused, and Stripe still reads it open or uncollectible: stamped, tried again later. */
  failed: number;
  /** Refused, and the read-back failed too: nothing counted, tried again tomorrow. */
  unread: number;
  /** Refused for the {@link STALE_VOID_ALERT_AFTER}th time on this pass. */
  stuck: number;
}> {
  const invoicing = options.invoicing ?? invoicingProviderFromEnvironment();
  const cutoff = new Date(options.now.getTime() - PUBLIC_PACKAGE_INVOICE_DAYS * DAY_MS);
  const retryBefore = new Date(options.now.getTime() - RETRY_AFTER_DAYS * DAY_MS);
  const stale = await db
    .select({
      id: orders.id,
      shopId: orders.shopId,
      failures: orders.autoVoidFailures,
      stripeAccountId: orders.stripeAccountId,
      stripeInvoiceId: orders.stripeInvoiceId,
    })
    .from(orders)
    .where(
      and(
        eq(orders.source, "public"),
        eq(orders.status, "open"),
        eq(orders.collection, "stripe_invoice"),
        lt(orders.createdAt, cutoff),
        or(isNull(orders.autoVoidFailedAt), lt(orders.autoVoidFailedAt, retryBefore)),
        exists(
          db
            .select({ id: orderLineItems.id })
            .from(orderLineItems)
            .where(
              and(
                eq(orderLineItems.orderId, orders.id),
                eq(orderLineItems.shopId, orders.shopId),
                eq(orderLineItems.kind, "dive_package"),
              ),
            ),
        ),
      ),
    )
    .orderBy(
      ...unshownOrder(
        sql`${orders.autoVoidFailedAt} asc nulls first`,
        asc(orders.createdAt),
        asc(orders.id),
      ),
    )
    .limit(SWEEP_LIMIT);

  const summary = {
    considered: stale.length,
    voided: 0,
    refreshed: 0,
    failed: 0,
    unread: 0,
    stuck: 0,
  };
  for (const order of stale) {
    const result = await voidOrder(db, order.shopId, order.id, invoicing);
    if (result) {
      summary.voided += 1;
      log("orders.stale_public_invoice_voided", "info", {
        shopId: order.shopId,
        orderId: order.id,
      });
      continue;
    }
    // A failed read is not a refusal: nothing is counted.
    const lookup =
      order.stripeAccountId && order.stripeInvoiceId
        ? await invoicing.retrieveInvoice(order.stripeAccountId, order.stripeInvoiceId)
        : ({ status: "failed" } as const);
    if (lookup.status !== "ok") {
      summary.unread += 1;
      log("orders.stale_public_invoice_unread", "warn", {
        shopId: order.shopId,
        orderId: order.id,
      });
      continue;
    }
    // `uncollectible` is not settled (Stripe can still void it), so it is a refusal like `open`.
    if (lookup.invoice.status === "paid" || lookup.invoice.status === "void") {
      const refreshed = await refreshOrderStatus(db, order.shopId, order.id, invoicing);
      if (refreshed && refreshed.status !== "open") {
        summary.refreshed += 1;
        log("orders.stale_public_invoice_refreshed", "info", {
          shopId: order.shopId,
          orderId: order.id,
          status: refreshed.status,
        });
        continue;
      }
    }
    const failures = order.failures + 1;
    await db
      .update(orders)
      .set({ autoVoidFailedAt: options.now, autoVoidFailures: failures })
      .where(and(eq(orders.id, order.id), eq(orders.shopId, order.shopId)));
    summary.failed += 1;
    if (failures === STALE_VOID_ALERT_AFTER) summary.stuck += 1;
    log("orders.stale_public_invoice_void_failed", "warn", {
      shopId: order.shopId,
      orderId: order.id,
      failures,
    });
  }
  return summary;
}
