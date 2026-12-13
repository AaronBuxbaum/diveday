import { and, desc, eq, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  type CounterCollection,
  type CreateOrderOutcome,
  createOrder,
  type NewOrderLineItem,
  recordCounterOrder,
  voidOrder,
  voidPaidCounterOrder,
} from "@/db/money/orders";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import { type OrderCollection, orders, workOrderBills, workOrders } from "@/db/schema/index";
import {
  type WorkOrderBillStatus,
  workOrderBillAllowsAnother,
} from "@/lib/gear/work-order-follow-up";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { nowDate } from "@/lib/time/clock";

export type WorkOrderBillSummary = {
  orderId: string;
  status: WorkOrderBillStatus;
  totalCents: number;
  amountPaidCents: number;
  currency: string;
  hostedInvoiceUrl: string | null;
  /** How the money came: a Stripe invoice, or cash or card machine at pickup. */
  collection: OrderCollection;
  sentAt: Date;
};

/** The ticket's bill: the newest order raised from it, with that order's own status. */
export async function getWorkOrderBill(
  db: DbExecutor,
  shopId: string,
  workOrderId: string,
): Promise<WorkOrderBillSummary | null> {
  const [row] = await db
    .select({
      orderId: orders.id,
      status: orders.status,
      totalCents: orders.totalCents,
      amountPaidCents: orders.amountPaidCents,
      currency: orders.currency,
      hostedInvoiceUrl: orders.hostedInvoiceUrl,
      collection: orders.collection,
      sentAt: workOrderBills.createdAt,
    })
    .from(workOrderBills)
    .innerJoin(orders, and(eq(orders.id, workOrderBills.orderId), eq(orders.shopId, shopId)))
    .where(and(eq(workOrderBills.shopId, shopId), eq(workOrderBills.workOrderId, workOrderId)))
    .orderBy(desc(workOrderBills.seq))
    .limit(1);
  return row ?? null;
}

export type BillWorkOrderOutcome =
  | { ok: true; orderId: string }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_customer"
        | "no_lines"
        | "already_billed"
        | Extract<CreateOrderOutcome, { ok: false }>["reason"];
    };

/**
 * **Send the bill**: one Stripe order built from the ticket's parts and labor,
 * through `createOrder` — never a parallel billing path (ADR 20260719-stripe-connect-orders).
 * `createOrder` keeps every
 * rule it has: owner or manager only, the shop's currency, its line limits, a
 * connected account, a customer with an address.
 *
 * The lines arrive composed (`billLinesForWorkOrder` plus the caller's words,
 * since this layer writes no sentences) and are refused when empty.
 *
 * **One open bill per ticket.** Refused up front while the newest bill is open
 * or settled; and because the Stripe call cannot sit inside a transaction, the
 * link is written under a row lock that checks again — two staffers pressing
 * Send at once leave one bill, and the loser's invoice is voided at Stripe
 * before anybody is asked to pay it.
 */
export async function billWorkOrder(
  db: AppDb,
  input: {
    shopId: string;
    workOrderId: string;
    actorPersonId: string;
    description: string;
    lineItems: NewOrderLineItem[];
  },
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<BillWorkOrderOutcome> {
  const [workOrder] = await db
    .select({ id: workOrders.id, personId: workOrders.personId })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.id, input.workOrderId),
        eq(workOrders.shopId, input.shopId),
        isNull(workOrders.deletedAt),
      ),
    )
    .limit(1);
  if (!workOrder) return { ok: false, reason: "not_found" };
  if (!workOrder.personId) return { ok: false, reason: "not_customer" };
  if (input.lineItems.length === 0) return { ok: false, reason: "no_lines" };

  const before = await getWorkOrderBill(db, input.shopId, workOrder.id);
  if (!workOrderBillAllowsAnother(before?.status ?? null)) {
    return { ok: false, reason: "already_billed" };
  }

  const created = await createOrder(
    db,
    {
      shopId: input.shopId,
      personId: workOrder.personId,
      createdByPersonId: input.actorPersonId,
      description: input.description,
      lineItems: input.lineItems,
    },
    invoicing,
  );
  if (!created.ok) return created;

  const linked = await db.transaction(async (tx) => {
    await tx
      .select({ id: workOrders.id })
      .from(workOrders)
      .where(eq(workOrders.id, workOrder.id))
      .for("update");
    const current = await getWorkOrderBill(tx, input.shopId, workOrder.id);
    if (current && current.orderId !== before?.orderId) return false;
    await tx.insert(workOrderBills).values({
      shopId: input.shopId,
      workOrderId: workOrder.id,
      orderId: created.order.id,
      createdByPersonId: input.actorPersonId,
      createdAt: nowDate(),
    });
    return true;
  });
  if (!linked) {
    await voidOrder(db, input.shopId, created.order.id, invoicing);
    return { ok: false, reason: "already_billed" };
  }
  return { ok: true, orderId: created.order.id };
}

export type CounterPaymentOutcome =
  | { ok: true; orderId: string }
  | { ok: false; reason: "not_found" | "not_customer" | "no_lines" | "already_billed" | "invalid" };

/**
 * **Paid at pickup, in cash or on the shop's card machine**. Without it a
 * bill reading "Collected at the counter." on an unpaid ticket
 * looks paid, and nothing records the money, so cash bench work never
 * reached Reports' Gear bench line.
 *
 * The ticket's lines become a paid counter order through `recordCounterOrder`
 * (ADR 20261009-counter-payments), linked as the ticket's bill, so the card
 * shows Paid, Reports files it under the bench, and a second bill is refused
 * like any settled one. Any active staff member may record it, as any counter
 * money; `recordCounterOrder` re-checks that, the payer's shop and the lines.
 *
 * One bill per ticket holds here as it does for Send the bill: refused up
 * front while a bill is open or settled, and checked again under the ticket's
 * lock, the loser's order voided rather than left as a second payment.
 */
export async function recordWorkOrderCounterPayment(
  db: AppDb,
  input: {
    shopId: string;
    workOrderId: string;
    actorPersonId: string;
    collection: CounterCollection;
    description: string;
    lineItems: NewOrderLineItem[];
  },
): Promise<CounterPaymentOutcome> {
  const [workOrder] = await db
    .select({ id: workOrders.id, personId: workOrders.personId })
    .from(workOrders)
    .where(
      and(
        eq(workOrders.id, input.workOrderId),
        eq(workOrders.shopId, input.shopId),
        isNull(workOrders.deletedAt),
      ),
    )
    .limit(1);
  if (!workOrder) return { ok: false, reason: "not_found" };
  if (!workOrder.personId) return { ok: false, reason: "not_customer" };
  if (input.lineItems.length === 0) return { ok: false, reason: "no_lines" };
  const before = await getWorkOrderBill(db, input.shopId, workOrder.id);
  if (!workOrderBillAllowsAnother(before?.status ?? null)) {
    return { ok: false, reason: "already_billed" };
  }

  const recorded = await recordCounterOrder(db, {
    shopId: input.shopId,
    personId: workOrder.personId,
    createdByPersonId: input.actorPersonId,
    collection: input.collection,
    description: input.description,
    lineItems: input.lineItems,
  });
  if (!recorded.ok) return { ok: false, reason: "invalid" };

  const linked = await db.transaction(async (tx) => {
    await tx
      .select({ id: workOrders.id })
      .from(workOrders)
      .where(eq(workOrders.id, workOrder.id))
      .for("update");
    const current = await getWorkOrderBill(tx, input.shopId, workOrder.id);
    if (current && current.orderId !== before?.orderId) return false;
    await tx.insert(workOrderBills).values({
      shopId: input.shopId,
      workOrderId: workOrder.id,
      orderId: recorded.order.id,
      createdByPersonId: input.actorPersonId,
      createdAt: nowDate(),
    });
    return true;
  });
  if (!linked) {
    // A second tap recorded the same money and lost the link: void it so one
    // payment stands, the way `billWorkOrder` voids a losing invoice.
    await voidPaidCounterOrder(db, input.shopId, recorded.order.id);
    return { ok: false, reason: "already_billed" };
  }
  return { ok: true, orderId: recorded.order.id };
}
