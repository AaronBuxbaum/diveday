import { and, desc, eq, sql } from "drizzle-orm";
import { canPersonRefund, loadActiveStaffRoles } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import {
  getOrderableCustomer,
  type NewCounterOrderInput,
  recordCounterOrder,
} from "@/db/money/orders";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import {
  activityEventsAllAudiences,
  includingRemoved,
  orders,
  people,
  peopleWithRemoved,
} from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { canManageOrders, isStaff } from "@/lib/accounts/authz";
import { orderTransitionAllowed } from "@/lib/money/order-transition";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { remainingCounterReceipt } from "./rules";

/** Local receipt recording never creates a payment, invoice, email or card request. */
export async function recordPurchase(
  db: AppDb,
  input: NewCounterOrderInput & { attemptId: string; currency: string },
) {
  if (!isUuid(input.attemptId) || input.currency !== (await getShopCurrency(db, input.shopId))) {
    return { ok: false, reason: "invalid" } as const;
  }
  return recordCounterOrder(db, input);
}

/** Recording belongs to every live staff role, independently of Stripe setup. */
export async function getPurchaseForm(
  db: AppDb,
  shopId: string,
  personId: string,
  customerId?: string,
) {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  if (!roles || !isStaff(roles)) return null;
  const [customer, currency] = await Promise.all([
    customerId && isUuid(customerId) ? getOrderableCustomer(db, shopId, customerId) : null,
    getShopCurrency(db, shopId),
  ]);
  return { customer, currency, canCreateDue: canManageOrders(roles) };
}

type RefundInput = {
  shopId: string;
  orderId: string;
  actorPersonId: string;
  attemptId: string;
  amountCents: number;
  currency: string;
  expectedRefundedCents: number;
  reason: string;
};

/**
 * Record money ALREADY returned outside DiveDay. No provider refund call.
 * The receipt lock serializes partial refunds; expected totals refuse stale
 * forms, and the immutable activity UUID makes replay a no-op. Original
 * tax/tip/levy proportions remain fixed, including a wholly excluded receipt.
 */
export async function recordPurchaseRefund(db: AppDb, input: RefundInput) {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (
    ![input.orderId, input.attemptId].every(isUuid) ||
    !Number.isSafeInteger(input.amountCents) ||
    input.amountCents <= 0 ||
    !Number.isSafeInteger(input.expectedRefundedCents) ||
    input.expectedRefundedCents < 0 ||
    !input.reason.trim() ||
    input.reason.length > 200
  )
    return invalid;
  if (!(await canPersonRefund(db, input.shopId, input.actorPersonId)))
    return { ok: false, reason: "not_authorized" } as const;
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, input.orderId), eq(orders.shopId, input.shopId)))
      .for("update");
    if (
      !order ||
      order.stripeInvoiceId !== null ||
      order.collection === "stripe_invoice" ||
      order.bookingId !== null ||
      order.currency !== input.currency ||
      !order.counterReceipt
    )
      return invalid;
    const [replay] = await tx
      .select()
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.id, input.attemptId),
          eq(activityEventsAllAudiences.shopId, input.shopId),
        ),
      );
    if (replay)
      return replay.shopId === input.shopId &&
        replay.orderId === order.id &&
        replay.actorPersonId === input.actorPersonId &&
        replay.params.amountCents === String(input.amountCents) &&
        replay.params.reason === input.reason.trim()
        ? ({ ok: true, order } as const)
        : invalid;
    const amountPaidCents = order.amountPaidCents - input.amountCents;
    if (
      !orderTransitionAllowed(
        order.status,
        amountPaidCents === 0 ? "refunded" : "partly_refunded",
        "counter",
      ) ||
      order.refundedCents !== input.expectedRefundedCents ||
      input.amountCents > order.amountPaidCents
    )
      return invalid;
    const [actor] = await tx
      .select({ name: people.fullName })
      .from(people)
      .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)));
    if (!actor) return invalid;
    const [event] = await tx
      .insert(activityEventsAllAudiences)
      .values({
        id: input.attemptId,
        shopId: input.shopId,
        orderId: order.id,
        actorPersonId: input.actorPersonId,
        subjectPersonId: order.personId,
        code: "order_refunded",
        audience: "staff",
        params: {
          actor: actor.name,
          amountCents: String(input.amountCents),
          currency: order.currency,
          reason: input.reason.trim(),
          purchaseRefund: "true",
        },
      })
      .onConflictDoNothing({ target: activityEventsAllAudiences.id })
      .returning({ id: activityEventsAllAudiences.id });
    // Another receipt used this request UUID. No money write has happened.
    if (!event) return invalid;
    const remaining = remainingCounterReceipt(
      order.counterReceipt,
      order.totalCents,
      amountPaidCents,
    );
    const now = nowDate();
    const [updated] = await tx
      .update(orders)
      .set({
        status: amountPaidCents === 0 ? "refunded" : "partly_refunded",
        amountPaidCents,
        refundedCents: order.refundedCents + input.amountCents,
        taxCents: remaining.taxCents,
        tipCents: remaining.tipCents,
        passThroughCents: remaining.passThroughCents,
        refundedAt: order.refundedAt ?? now,
        updatedAt: now,
      })
      .where(and(eq(orders.id, order.id), eq(orders.shopId, input.shopId)))
      .returning();
    if (!updated) throw new Error("purchase_refund_missing_order");
    await recordOrderCollection(tx, input.shopId, order.id);
    await enqueueOrderIntegrationEvent(tx, {
      shopId: input.shopId,
      orderId: order.id,
      eventType: "order.refunded",
      idempotencyKey: `order:${order.id}:external-refund:${input.attemptId}`,
      status: updated.status,
      amountPaidCents,
      refundedCents: updated.refundedCents,
      refundCents: input.amountCents,
    });
    return { ok: true, order: updated } as const;
  });
}

/** Existing shop activity retention/erasure rules also govern this refund history. */
export async function purchaseRefundHistory(db: AppDb, shopId: string, orderId: string) {
  return db
    .select({
      id: activityEventsAllAudiences.id,
      at: activityEventsAllAudiences.occurredAt,
      params: activityEventsAllAudiences.params,
      actorName: peopleWithRemoved.fullName,
    })
    .from(activityEventsAllAudiences)
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, activityEventsAllAudiences.actorPersonId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        eq(activityEventsAllAudiences.orderId, orderId),
        eq(activityEventsAllAudiences.code, "order_refunded"),
        sql`${activityEventsAllAudiences.params}->>'purchaseRefund' = 'true'`,
      ),
    )
    .orderBy(desc(activityEventsAllAudiences.seq))
    .limit(50);
}
