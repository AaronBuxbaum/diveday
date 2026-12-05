import { and, eq, isNull } from "drizzle-orm";
import { canPersonManageOrders, loadActiveStaffRoles } from "@/db/accounts/authz";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { grantPackageEntitlementsForPaidOrder } from "@/db/money/dive-packages";
import { setBookingPaymentIfNotFinal } from "@/db/money/payments";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { Order, OrderCollection } from "@/db/schema";
import { activityEvents, orderLineItems, orders, people, shops } from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { livePerson } from "@/db/trips/trips-live";
import { isStaff } from "@/lib/accounts/authz";
import { MAX_LINE_ITEMS_PER_ORDER } from "@/lib/money/order-limits";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { ancillaryTotals } from "@/lib/money/purchase-lines";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { log } from "@/lib/platform/log";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import {
  lineItemIsValid,
  MAX_ORDER_DESCRIPTION_LENGTH,
  maxLineItemUnitAmountCents,
  type NewOrderLineItem,
} from "./create";

/** How a counter order's money was taken: anything but a Stripe invoice. */
export type CounterCollection = Extract<
  OrderCollection,
  "cash" | "card_machine" | "bank_transfer" | "other"
>;

export type NewCounterOrderInput = {
  /** Stable request UUID: retrying a receipt never creates a second purchase. */
  attemptId?: string;
  /** Included amounts, not added to the line total. Omitted tax means unknown. */
  taxCents?: number;
  tipCents?: number;
  receiptReference?: string | null;
  /** Actual receipt time, no later than the recording clock. */
  collectedAt?: Date;
  shopId: string;
  /** Null for a walk-in; a named payer must belong to this shop. */
  personId: string | null;
  /** The staff member who took the money; any active staff role will do. */
  createdByPersonId: string;
  collection: CounterCollection;
  /** Same shape and bounds as {@link createOrder}'s. */
  lineItems: NewOrderLineItem[];
  description?: string | null;
};

export type RecordCounterOrderOutcome =
  | { ok: true; order: Order }
  | { ok: false; reason: "invalid" };

const COUNTER_COLLECTIONS: ReadonlySet<string> = new Set<CounterCollection>([
  "cash",
  "card_machine",
  "bank_transfer",
  "other",
]);

/**
 * How an open invoice can be settled outside Stripe: the counter's two ways,
 * and a resort guest's **room charge** (fifth-loop ideas, item 57), which the
 * hotel collects and settles with the shop monthly.
 */
export type OpenOrderCollection = "cash" | "card_machine" | "room_charge";

const OPEN_ORDER_COLLECTIONS: ReadonlySet<string> = new Set<OpenOrderCollection>([
  "cash",
  "card_machine",
  "room_charge",
]);

/** Longest room number and hotel name a room charge keeps. */
export const ROOM_NUMBER_MAX = 20;
export const ROOM_HOTEL_MAX = 80;

/** The room a charge went to: a number, and the hotel when the shop serves several. */
export type RoomCharge = { number: string; hotel: string | null };

/**
 * Counter receipts cover rentals, merchandise, other services and separately
 * identified pass-through charges. Package credits and booking fares use
 * their own stricter writers rather than this any-staff receipt doorway.
 */
const COUNTER_LINE_KINDS: ReadonlySet<string> = new Set([
  "rental",
  "merchandise",
  "pass_through_fee",
  "other",
]);

/**
 * Record money a shop has already taken at the counter, in cash or on its own
 * card machine, as a paid order (ADR 20261009-counter-payments).
 *
 * Nothing is sent anywhere: no Stripe call, no email. The row is written
 * `paid` with `amount_paid_cents = total_cents`, the sum of the lines, so it
 * reads as Paid on the Orders ledger and counts in Reports exactly like a
 * settled invoice. `tax_cents` is 0 because the figure is what was collected,
 * tax included; DiveDay computed none of it.
 *
 * **Any active staff member may record one.** Taking cash for a rental is day
 * work, like renting the gear out (H-20260724-initial-gear-policy-sizing); billing a diver by invoice stays
 * owner/manager (H-20260724-staff-role-reach, `createOrder`). Every refusal is `invalid`: a caller
 * that is not staff here, a payer from another shop, or lines that would not
 * pass `createOrder`'s bounds.
 *
 * Emits `order.paid` under the same idempotency key a settled invoice uses, so
 * an accounting integration books it once, like any other paid order.
 */
export async function recordCounterOrder(
  db: AppDb,
  input: NewCounterOrderInput,
): Promise<RecordCounterOrderOutcome> {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (!COUNTER_COLLECTIONS.has(input.collection)) return invalid;
  if (input.attemptId !== undefined && !isUuid(input.attemptId)) return invalid;
  if ((input.receiptReference?.length ?? 0) > 100) return invalid;
  if (
    input.collectedAt &&
    (!Number.isFinite(input.collectedAt.getTime()) || input.collectedAt > nowDate())
  )
    return invalid;
  const roles = await loadActiveStaffRoles(db, input.shopId, input.createdByPersonId);
  if (!roles || !isStaff(roles)) return invalid;
  if (input.lineItems.length === 0 || input.lineItems.length > MAX_LINE_ITEMS_PER_ORDER) {
    return invalid;
  }
  if ((input.description?.length ?? 0) > MAX_ORDER_DESCRIPTION_LENGTH) return invalid;
  const currency = await getShopCurrency(db, input.shopId);
  const maxUnitAmountCents = maxLineItemUnitAmountCents(currency);
  if (!input.lineItems.every((item) => lineItemIsValid(item, maxUnitAmountCents))) {
    return invalid;
  }
  // A receipt grants no entitlement or seat: those transitions retain their
  // own gates. Merchandise and ordinary services are counter work too.
  if (!input.lineItems.every((item) => COUNTER_LINE_KINDS.has(item.kind) && !item.packageId)) {
    return invalid;
  }

  if (input.personId !== null) {
    if (!isUuid(input.personId)) return invalid;
    const [payer] = await db
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.id, input.personId),
          eq(people.shopId, input.shopId),
          isNull(people.deletedAt),
        ),
      )
      .limit(1);
    if (!payer) return invalid;
  }

  const lineTotals = ancillaryTotals(input.lineItems, currency);
  if (!lineTotals) return invalid;
  const { totalCents, passThroughCents } = lineTotals;
  const taxCents = input.taxCents ?? 0;
  const tipCents = input.tipCents ?? 0;
  if (
    ![taxCents, tipCents, totalCents].every(Number.isSafeInteger) ||
    totalCents < 0 ||
    totalCents > 2_147_483_647 ||
    taxCents < 0 ||
    tipCents < 0 ||
    taxCents + tipCents + passThroughCents > totalCents
  )
    return invalid;
  const now = nowDate();

  const order = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(orders)
      .values({
        ...(input.attemptId ? { id: input.attemptId } : {}),
        shopId: input.shopId,
        bookingId: null,
        personId: input.personId,
        createdByPersonId: input.createdByPersonId,
        status: "paid",
        collection: input.collection,
        currency,
        totalCents,
        passThroughCents,
        taxCents,
        tipCents,
        counterReceipt: {
          taxCents,
          taxKnown: input.taxCents !== undefined,
          tipCents,
          passThroughCents,
          reference: input.receiptReference?.trim() || null,
        },
        amountPaidCents: totalCents,
        description: input.description ?? null,
        stripeAccountId: null,
        stripeCustomerId: null,
        stripeInvoiceId: null,
        finalizedAt: now,
        paidAt: input.collectedAt ?? now,
      })
      .onConflictDoNothing({ target: orders.id })
      .returning();
    if (!created) {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.id, input.attemptId ?? "00000000-0000-0000-0000-000000000000"),
            eq(orders.shopId, input.shopId),
          ),
        );
      if (
        !existing ||
        existing.personId !== input.personId ||
        existing.createdByPersonId !== input.createdByPersonId ||
        existing.collection !== input.collection ||
        existing.totalCents !== totalCents ||
        existing.counterReceipt?.reference !== (input.receiptReference?.trim() || null) ||
        existing.description !== (input.description ?? null)
      )
        return null;
      const items = await tx
        .select()
        .from(orderLineItems)
        .where(
          and(eq(orderLineItems.orderId, existing.id), eq(orderLineItems.shopId, input.shopId)),
        );
      const fingerprint = (
        rows: { kind: string; description: string; quantity: number; unitAmountCents: number }[],
      ) =>
        JSON.stringify(
          rows
            .map(({ kind, description, quantity, unitAmountCents }) => [
              kind,
              description,
              quantity,
              unitAmountCents,
            ])
            .sort(),
        );
      if (
        fingerprint(items) !== fingerprint(input.lineItems) ||
        existing.counterReceipt?.taxCents !== taxCents ||
        existing.counterReceipt?.tipCents !== tipCents ||
        existing.counterReceipt?.taxKnown !== (input.taxCents !== undefined) ||
        (input.collectedAt && existing.paidAt?.getTime() !== input.collectedAt.getTime())
      )
        return null;
      return existing;
    }
    await recordOrderCollection(tx, created.shopId, created.id);

    await tx.insert(orderLineItems).values(
      input.lineItems.map((item) => ({
        shopId: input.shopId,
        orderId: created.id,
        kind: item.kind,
        description: item.description,
        quantity: item.quantity,
        unitAmountCents: item.unitAmountCents,
        packageId: item.packageId ?? null,
      })),
    );

    const [actor] = await tx
      .select({ name: people.fullName })
      .from(people)
      .where(
        and(eq(people.id, input.createdByPersonId), eq(people.shopId, input.shopId), livePerson()),
      );
    await tx.insert(activityEvents).values({
      shopId: input.shopId,
      orderId: created.id,
      actorPersonId: input.createdByPersonId,
      subjectPersonId: input.personId,
      code: "purchase_recorded",
      audience: "staff",
      params: {
        actor: actor?.name ?? "",
        amountCents: String(totalCents),
        currency,
        method: input.collection,
      },
    });

    // The same paid-order consequences `createOrder` runs for an invoice Stripe
    // already reports paid: a package bought over the counter is a package.
    await grantPackageEntitlementsForPaidOrder(tx, {
      shopId: input.shopId,
      orderId: created.id,
      purchasedAt: created.paidAt ?? undefined,
    });
    await enqueueOrderIntegrationEvent(tx, {
      shopId: input.shopId,
      orderId: created.id,
      eventType: "order.paid",
      idempotencyKey: `order:${created.id}:paid`,
      status: created.status,
      amountPaidCents: created.amountPaidCents,
      refundedCents: created.refundedCents,
    });
    return created;
  });

  return order ? { ok: true, order } : invalid;
}

export type RecordPaymentOnOrderOutcome =
  | { ok: true; order: Order }
  | {
      ok: false;
      /**
       * - `invalid` — no such open invoice here, a method that is not counter
       *   money, or a caller who is not staff.
       * - `stripe_refused` — Stripe would not mark the invoice paid, most often
       *   because the diver paid it online meanwhile; Refresh shows which.
       * - `stripe_unknown` — Stripe did not answer (timed out, threw, 5xx), so
       *   it may have marked the invoice. The claim stands: Stripe's echo
       *   finishes it if the mark landed, and it goes stale if it did not. The
       *   staffer checks the order rather than tapping again.
       * - `claim_held` — another tap's claim on this invoice is still waiting
       *   on Stripe.
       * - `not_configured` — no Stripe key to tell Stripe with.
       */
      reason: "invalid" | "stripe_refused" | "stripe_unknown" | "claim_held" | "not_configured";
    };

/**
 * **Record payment: cash / card machine** on an open order (fourth UX review,
 * item 19; ADR 20261009-counter-payments, amended 2026-10-14). Felix walks in
 * and pays the $340 balance the shop invoiced him; the order is still a
 * Stripe invoice, and nothing could record that the money came over the
 * counter.
 *
 * **Claim, then Stripe, then the row** (the shape `claimOrderRefund` gives a
 * refund). Under the row's lock, an open invoice is *claimed*: its
 * `collection` becomes the counter method while it stays `open`, and that
 * commits before Stripe is called. Then the invoice is marked paid out of
 * band, so Stripe stops asking the diver for it. Then, under the lock again,
 * the claim is finished: `amount_paid_cents` is the total and `paid_at` is
 * now. If Stripe refuses (most often because the diver paid online a moment
 * earlier) the claim is given back and nothing is recorded. If Stripe does not
 * answer, the claim is left standing: it may have marked the invoice, and
 * giving the row back to Stripe collection would let the echo book the cash
 * as a Stripe payment. The echo finishes it, or it goes stale.
 *
 * The claim is what makes Stripe's own echo safe. The `invoice.paid` the mark
 * sends back can arrive before the mark's HTTP call returns; it finds the row
 * claimed and finishes the counter settlement itself rather than booking the
 * cash as a Stripe payment (`applyInvoicePaid`), and this call then reads the
 * row it finished. A diver's own online payment arriving during the claim
 * waits instead (Stripe delivers it again), because Stripe is about to refuse
 * the mark. The claim is `counter_claimed_at`; one older than `PAYMENT_CLAIM_STALE_AFTER_MS`
 * belonged to a call that died and may be taken again. The mark carries one
 * idempotency key per order, so a retake replays the first call.
 *
 * The Stripe ids stay, so diver erasure still files the Stripe customer's
 * deletion request; every Stripe operation refuses the order from here on
 * (`stripeInvoiceOf`), as it does any counter order. The booking the order was
 * raised for is marked paid, as a settled invoice marks it, with the method as
 * the seat's provider so the roster says it was paid at the counter. **Any
 * active staff member may record one**, like any counter money (H-20260724-initial-gear-policy-sizing); the
 * caller asks for the money step-up and writes the activity line.
 */
export async function recordPaymentOnOpenOrder(
  db: AppDb,
  input: {
    shopId: string;
    orderId: string;
    actorPersonId: string;
    collection: OpenOrderCollection;
    /** Required for, and only for, a room charge. */
    room?: RoomCharge | null;
    /**
     * When the money changed hands, if not now: a held counter tap's own
     * time (issue #3030), so the payment lands on the day it was taken.
     */
    paidAt?: Date;
  },
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<RecordPaymentOnOrderOutcome> {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (!OPEN_ORDER_COLLECTIONS.has(input.collection)) return invalid;
  const room = input.collection === "room_charge" ? (input.room ?? null) : null;
  if (input.collection === "room_charge") {
    if (!room?.number || room.number.length > ROOM_NUMBER_MAX) return invalid;
    if ((room.hotel?.length ?? 0) > ROOM_HOTEL_MAX) return invalid;
  }
  const roles = await loadActiveStaffRoles(db, input.shopId, input.actorPersonId);
  if (!roles || !isStaff(roles)) return invalid;

  const now = nowDate();
  const claimed = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, input.orderId), eq(orders.shopId, input.shopId)))
      .for("update");
    if (current?.status !== "open" || current.stripePaymentIntentId !== null) return null;
    if (current.counterClaimedAt !== null && !isStaleCounterClaim(current, now)) return "held";
    if (current.collection !== "stripe_invoice" && current.counterClaimedAt === null) return null;
    const [row] = await tx
      .update(orders)
      .set({
        collection: input.collection,
        roomNumber: room?.number ?? null,
        roomHotel: room?.hotel || null,
        counterClaimedAt: now,
        updatedAt: now,
      })
      .where(eq(orders.id, current.id))
      .returning();
    return row ?? null;
  });
  if (claimed === "held") return { ok: false, reason: "claim_held" };
  // A claim keeps the Stripe ids, so they are still there to tell Stripe with.
  if (!claimed?.stripeAccountId || !claimed.stripeInvoiceId) return invalid;

  let marked: Awaited<ReturnType<InvoicingProvider["markInvoicePaidOutOfBand"]>>;
  try {
    marked = await invoicing.markInvoicePaidOutOfBand(
      claimed.stripeAccountId,
      claimed.stripeInvoiceId,
      `order:${claimed.id}:paid_out_of_band`,
    );
  } catch (error) {
    // No answer to trust: Stripe may have marked it. Same as `unknown`.
    log("order.counter_mark_threw", "warn", {
      orderId: claimed.id,
      shopId: claimed.shopId,
      error: error instanceof Error ? error.name : "unknown",
    });
    marked = { status: "unknown" };
  }
  if (marked.status === "refused" || marked.status === "not_configured") {
    await releaseCounterClaim(db, claimed);
    return {
      ok: false,
      reason: marked.status === "not_configured" ? "not_configured" : "stripe_refused",
    };
  }
  const answered = marked.status === "paid";

  const settled = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(orders).where(eq(orders.id, claimed.id)).for("update");
    if (!current || current.collection !== input.collection) return null;
    // Stripe's echo got here first and finished the claim, on its own clock;
    // a held tap's time is still when the money was taken.
    if (current.status === "paid") {
      return input.paidAt ? restampCounterPaidAt(tx, current, input.paidAt) : current;
    }
    if (current.status !== "open") return null;
    // Unanswered: the claim stands for the echo, or for its horizon.
    if (!answered) return "unanswered" as const;
    if (current.counterClaimedAt?.getTime() !== claimed.counterClaimedAt?.getTime()) return null;
    return settleCounterClaim(tx, current, input.collection, input.paidAt);
  });
  if (settled === "unanswered") {
    log("order.counter_mark_unanswered", "warn", { orderId: claimed.id, shopId: claimed.shopId });
    return { ok: false, reason: "stripe_unknown" };
  }
  if (!settled) {
    // Stripe holds the invoice paid and the row moved on without us. Logged,
    // never thrown; the page reads the order as it now stands.
    log("order.counter_settle_lost_race", "warn", { orderId: claimed.id, shopId: claimed.shopId });
    return invalid;
  }
  return { ok: true, order: settled };
}

export type RecordDemoPaymentOutcome =
  | { ok: true; order: Order }
  /**
   * - `not_demo` — the shop is not a demo shop; a real shop's invoice goes
   *   through {@link recordPaymentOnOpenOrder}, which tells Stripe.
   * - `invalid` — not cash or the card machine, a caller who is not staff, or
   *   no open, unpaid invoice of this shop's by that id.
   */
  | { ok: false; reason: "not_demo" | "invalid" };

/**
 * **Record payment on a demo order** (market sheet 2026-10-22, item 6): cash
 * or the card machine, on an open invoice of a demo shop, settled here and
 * nowhere else. A demo invoice's Stripe ids are made up, so
 * {@link recordPaymentOnOpenOrder}'s mark-paid-out-of-band call has nothing to
 * mark; counter money never needed Stripe to begin with.
 *
 * **Stripe is out of reach by construction**: this function takes no
 * invoicing provider and calls none. **A real shop is out of reach by the
 * shop row**: `shops.is_demo` is read, under a lock, in the transaction that
 * writes, with the order matched on both its id and that shop, so neither a
 * flag flipped mid-call nor an order id from another shop gets through. Room
 * charges stay on the Stripe path's side (the brief named only the counter's
 * two methods). Settled exactly as a real counter payment settles, through
 * `settleCounterClaim`: paid in full, the seat marked paid, `order.paid`
 * queued. The caller asks for the money step-up and writes the activity line.
 */
export async function recordDemoPaymentOnOpenOrder(
  db: AppDb,
  input: {
    shopId: string;
    orderId: string;
    actorPersonId: string;
    collection: CounterCollection;
    /** When the money changed hands, if not now (see `recordPaymentOnOpenOrder`). */
    paidAt?: Date;
  },
): Promise<RecordDemoPaymentOutcome> {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (!COUNTER_COLLECTIONS.has(input.collection)) return invalid;
  const roles = await loadActiveStaffRoles(db, input.shopId, input.actorPersonId);
  if (!roles || !isStaff(roles)) return invalid;

  return db.transaction(async (tx): Promise<RecordDemoPaymentOutcome> => {
    const [shop] = await tx
      .select({ isDemo: shops.isDemo })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .for("share");
    if (shop?.isDemo !== true) return { ok: false, reason: "not_demo" };
    const now = nowDate();
    const [current] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, input.orderId), eq(orders.shopId, input.shopId)))
      .for("update");
    if (
      current?.status !== "open" ||
      current.collection !== "stripe_invoice" ||
      current.stripePaymentIntentId !== null ||
      current.counterClaimedAt !== null
    ) {
      return invalid;
    }
    const [claimed] = await tx
      .update(orders)
      .set({ collection: input.collection, counterClaimedAt: now, updatedAt: now })
      .where(eq(orders.id, current.id))
      .returning();
    const settled = claimed
      ? await settleCounterClaim(tx, claimed, input.collection, input.paidAt)
      : null;
    return settled ? { ok: true, order: settled } : invalid;
  });
}

/**
 * True for an `open` order claimed for counter money (`recordPaymentOnOpenOrder`)
 * whose claim is older than the refund claim's horizon: the call that made it
 * died between the claim and Stripe's answer.
 */
export function isStaleCounterClaim(
  order: Pick<Order, "status" | "counterClaimedAt">,
  now: Date,
): boolean {
  return (
    order.status === "open" &&
    order.counterClaimedAt !== null &&
    order.counterClaimedAt.getTime() < now.getTime() - PAYMENT_CLAIM_STALE_AFTER_MS
  );
}

/**
 * Give a counter claim back to Stripe collection: Stripe refused the mark, or
 * the claim went stale. Only that claim (its method and its stamp), and only
 * while it is still open; a row that moved on, or was claimed again, is left
 * as it is.
 */
export async function releaseCounterClaim(db: DbExecutor, claimed: Order): Promise<void> {
  if (claimed.counterClaimedAt === null) return;
  await db
    .update(orders)
    .set({
      collection: "stripe_invoice",
      roomNumber: null,
      roomHotel: null,
      counterClaimedAt: null,
      updatedAt: nowDate(),
    })
    .where(
      and(
        eq(orders.id, claimed.id),
        eq(orders.status, "open"),
        eq(orders.collection, claimed.collection),
        eq(orders.counterClaimedAt, claimed.counterClaimedAt),
      ),
    );
}

/**
 * A counter claim Stripe's echo finished on its own clock, stamped with when
 * the money was actually taken (a held tap's time). Only that row, only while
 * it is the counter settlement the echo wrote.
 */
async function restampCounterPaidAt(
  tx: AppTransaction,
  current: Order,
  paidAt: Date,
): Promise<Order> {
  const [updated] = await tx
    .update(orders)
    .set({ paidAt, updatedAt: nowDate() })
    .where(and(eq(orders.id, current.id), eq(orders.status, "paid")))
    .returning();
  return updated ?? current;
}

/**
 * Finish a counter claim on a locked, `open` row: paid in full, now, by the
 * claimed method, with the seat and package entitlements following and
 * `order.paid` queued. One path for both finishers: `recordPaymentOnOpenOrder`
 * and Stripe's out-of-band echo (`applyInvoicePaid`).
 */
export async function settleCounterClaim(
  tx: AppTransaction,
  current: Order,
  collection: OrderCollection,
  paidAt?: Date,
): Promise<Order | null> {
  const now = nowDate();
  const [updated] = await tx
    .update(orders)
    .set({
      status: "paid",
      amountPaidCents: current.totalCents,
      paidAt: paidAt ?? now,
      counterClaimedAt: null,
      updatedAt: now,
    })
    .where(and(eq(orders.id, current.id), eq(orders.collection, collection)))
    .returning();
  if (!updated) return null;
  await recordOrderCollection(tx, updated.shopId, updated.id);
  if (updated.bookingId) {
    await setBookingPaymentIfNotFinal(tx, {
      shopId: updated.shopId,
      bookingId: updated.bookingId,
      status: "paid",
      amountCents: updated.totalCents,
      currency: updated.currency,
      provider: collection,
      // The invoice id, as a settled invoice writes it: Reports matches a
      // seat's payment to the order that paid it by this reference.
      providerRef: updated.stripeInvoiceId,
      receiptSource: { orderId: updated.id },
      operation: "order_settled",
    });
  }
  await grantPackageEntitlementsForPaidOrder(tx, {
    shopId: updated.shopId,
    orderId: updated.id,
    purchasedAt: now,
  });
  await enqueueOrderIntegrationEvent(tx, {
    shopId: updated.shopId,
    orderId: updated.id,
    eventType: "order.paid",
    idempotencyKey: `order:${updated.id}:paid`,
    status: updated.status,
    amountPaidCents: updated.amountPaidCents,
    refundedCents: updated.refundedCents,
  });
  return updated;
}

/**
 * A paid counter order that never reached Stripe: the only kind
 * `voidCounterOrder` takes back, and the only kind the order page offers Void
 * on. A counter-settled invoice keeps its Stripe ids, and Stripe cannot un-pay
 * it (ADR 20261009-counter-payments).
 */
export function isVoidableCounterOrder(
  order: Pick<Order, "collection" | "status" | "stripeInvoiceId">,
): boolean {
  return (
    order.collection !== "stripe_invoice" &&
    order.status === "paid" &&
    order.stripeInvoiceId === null
  );
}

export type VoidCounterOrderOutcome =
  | { ok: true; order: Order }
  | { ok: false; reason: "not_authorized" | "not_found" | "not_voidable" };

/**
 * Take back a counter order recorded by mistake (ADR 20261009-counter-payments).
 *
 * Local only, since nothing reached Stripe. Owner/manager, like every other
 * correction to the shop's money (H-20260724-staff-role-reach), even though recording one is any
 * staff member's: a void takes revenue off the books. It sets `void`, stamps
 * `voided_at`, and zeroes `amount_paid_cents`, so Reports, which sums that
 * column, drops it. Only a `paid` counter order qualifies; a Stripe invoice is
 * voided through Stripe (`voidOrder`) and refunded through Stripe
 * (`refundOrder`).
 *
 * **Not an invoice settled at the counter** (`recordPaymentOnOpenOrder`): that
 * one did reach Stripe, which holds the invoice paid out of band and has no
 * way to un-pay it. Voiding it here would leave the books disagreeing with
 * Stripe and the diver's hosted invoice reading paid, with no Stripe path
 * left to collect through. `isVoidableCounterOrder` is the rule the page reads
 * too, so the button is never offered on one.
 */
export async function voidCounterOrder(
  db: AppDb,
  input: { shopId: string; orderId: string; actorPersonId: string },
): Promise<VoidCounterOrderOutcome> {
  if (!(await canPersonManageOrders(db, input.shopId, input.actorPersonId))) {
    return { ok: false, reason: "not_authorized" };
  }
  return voidPaidCounterOrder(db, input.shopId, input.orderId);
}

/**
 * The void itself, with no role check: `voidCounterOrder` after its
 * owner/manager gate, and the bench's undo of a counter order a second tap
 * recorded a moment ago and lost the race to link (`recordWorkOrderCounterPayment`),
 * which is the system correcting itself rather than anyone's decision.
 */
export async function voidPaidCounterOrder(
  db: AppDb,
  shopId: string,
  orderId: string,
): Promise<VoidCounterOrderOutcome> {
  return db.transaction(async (tx): Promise<VoidCounterOrderOutcome> => {
    const [current] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
      .for("update");
    if (!current) return { ok: false, reason: "not_found" };
    if (!isVoidableCounterOrder(current)) return { ok: false, reason: "not_voidable" };
    const now = nowDate();
    const [updated] = await tx
      .update(orders)
      .set({
        status: "void",
        voidedAt: now,
        amountPaidCents: 0,
        taxCents: 0,
        tipCents: 0,
        passThroughCents: 0,
        updatedAt: now,
      })
      .where(eq(orders.id, current.id))
      .returning();
    if (!updated) return { ok: false, reason: "not_found" };
    await recordOrderCollection(tx, updated.shopId, updated.id);
    await enqueueVoidedOrderEvent(tx, updated);
    return { ok: true, order: updated };
  });
}

/**
 * Tell the accounting integrations an order is void (issue #2309), in the
 * transaction that voided it. One key per order, so a replayed void queues
 * nothing more; an adapter that never booked the sale does nothing with it.
 */
export async function enqueueVoidedOrderEvent(tx: DbExecutor, order: Order): Promise<void> {
  await enqueueOrderIntegrationEvent(tx, {
    shopId: order.shopId,
    orderId: order.id,
    eventType: "order.voided",
    idempotencyKey: `order:${order.id}:void`,
    status: order.status,
    amountPaidCents: order.amountPaidCents,
    refundedCents: order.refundedCents,
  });
}
