import { and, eq } from "drizzle-orm";
import { canPerson, loadActiveStaffRoles } from "@/db/accounts/authz";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { grantPackageEntitlementsForPaidOrder } from "@/db/money/dive-packages";
import { setBookingPaymentIfNotFinal } from "@/db/money/payments";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import { recordActivityRow } from "@/db/platform/operations";
import type { Order, OrderCollection } from "@/db/schema";
import { orderLineItems, orders, people, shops } from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { isStaff } from "@/lib/accounts/authz";
import type { ShopCurrency } from "@/lib/money/money";
import { MAX_LINE_ITEMS_PER_ORDER } from "@/lib/money/order-limits";
import { orderTransitionAllowed } from "@/lib/money/order-transition";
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

/** Settlement outside Stripe: cash, the card machine, or a resort guest's room charge (the hotel settles monthly). */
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

/** Counter receipt kinds; package credits and fares have their own stricter writers. */
const COUNTER_LINE_KINDS: ReadonlySet<string> = new Set([
  "rental",
  "merchandise",
  "pass_through_fee",
  "other",
]);

/** Whether the sale as typed is one a counter may record, before the database is asked anything. */
function counterInputIsWellFormed(input: NewCounterOrderInput): boolean {
  if (!COUNTER_COLLECTIONS.has(input.collection)) return false;
  if (input.attemptId !== undefined && !isUuid(input.attemptId)) return false;
  if ((input.receiptReference?.length ?? 0) > 100) return false;
  if (
    input.collectedAt &&
    (!Number.isFinite(input.collectedAt.getTime()) || input.collectedAt > nowDate())
  )
    return false;
  return true;
}

function counterLinesAreValid(input: NewCounterOrderInput, currency: ShopCurrency): boolean {
  const maxUnitAmountCents = maxLineItemUnitAmountCents(currency);
  if (!input.lineItems.every((item) => lineItemIsValid(item, maxUnitAmountCents))) {
    return false;
  }
  // A receipt grants no entitlement or seat: those transitions retain their
  // own gates. Merchandise and ordinary services are counter work too.
  return input.lineItems.every((item) => COUNTER_LINE_KINDS.has(item.kind) && !item.packageId);
}

type CounterTotals = {
  totalCents: number;
  passThroughCents: number;
  taxCents: number;
  tipCents: number;
};

/** The sale's figures, or null when the tax, tip and third-party fee do not fit inside the total. */
function counterTotals(input: NewCounterOrderInput, currency: ShopCurrency): CounterTotals | null {
  const lineTotals = ancillaryTotals(input.lineItems, currency);
  if (!lineTotals) return null;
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
    return null;
  return { totalCents, passThroughCents, taxCents, tipCents };
}

/** A replayed attempt id: the order it already made when every figure and line agrees, otherwise null. */
async function sameCounterOrderAlreadyRecorded(
  tx: AppTransaction,
  input: NewCounterOrderInput,
  { totalCents, taxCents, tipCents }: CounterTotals,
): Promise<Order | null> {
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
    .where(and(eq(orderLineItems.orderId, existing.id), eq(orderLineItems.shopId, input.shopId)));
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

async function recordCounterOrderActivity(
  tx: AppTransaction,
  input: NewCounterOrderInput,
  created: Pick<Order, "id" | "totalCents" | "currency">,
): Promise<void> {
  const [actor] = await tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.id, input.createdByPersonId), eq(people.shopId, input.shopId)));
  await recordActivityRow(tx, {
    shopId: input.shopId,
    orderId: created.id,
    actorPersonId: input.createdByPersonId,
    subjectPersonId: input.personId,
    code: "purchase_recorded",
    params: {
      actor: actor?.name ?? "",
      amountCents: String(created.totalCents),
      currency: created.currency,
      method: input.collection,
    },
  });
}

/**
 * Record counter money as a paid order (ADR 20261009-counter-payments): no Stripe, no email. Lines are tax-inclusive
 * and `tax_cents` is what the staffer typed. Any active staff may record one (H-20260724-initial-gear-policy-sizing);
 * every refusal is `invalid`. Emits `order.paid` under a settled invoice's key.
 */
export async function recordCounterOrder(
  db: AppDb,
  input: NewCounterOrderInput,
): Promise<RecordCounterOrderOutcome> {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (!counterInputIsWellFormed(input)) return invalid;
  const roles = await loadActiveStaffRoles(db, input.shopId, input.createdByPersonId);
  if (!roles || !isStaff(roles)) return invalid;
  if (input.lineItems.length === 0 || input.lineItems.length > MAX_LINE_ITEMS_PER_ORDER) {
    return invalid;
  }
  if ((input.description?.length ?? 0) > MAX_ORDER_DESCRIPTION_LENGTH) return invalid;
  const currency = await getShopCurrency(db, input.shopId);
  if (!counterLinesAreValid(input, currency)) return invalid;

  if (input.personId !== null) {
    if (!isUuid(input.personId)) return invalid;
    const [payer] = await db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
      .limit(1);
    if (!payer) return invalid;
  }

  const totals = counterTotals(input, currency);
  if (!totals) return invalid;
  const { totalCents, passThroughCents, taxCents, tipCents } = totals;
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
    if (!created) return sameCounterOrderAlreadyRecorded(tx, input, totals);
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

    await recordCounterOrderActivity(tx, input, created);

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
       * `invalid`; `stripe_refused` (often paid online meanwhile); `stripe_unknown` (the claim stands: the echo finishes
       * it or it goes stale, so check rather than tap again); `claim_held`; `not_configured`.
       */
      reason: "invalid" | "stripe_refused" | "stripe_unknown" | "claim_held" | "not_configured";
    };

/**
 * Record cash or card-machine payment on an open Stripe invoice (ADR 20261009-counter-payments).
 *
 * Claim, then Stripe, then the row (as `claimOrderRefund`): the claim commits first, the invoice is marked paid out
 * of band, and the claim is finished under the lock. A refusal gives the claim back; no answer leaves it standing.
 * The claim lets Stripe's early `invoice.paid` echo finish the counter settlement (`applyInvoicePaid`) rather than
 * book a Stripe payment; a diver's online payment meanwhile waits for redelivery. A claim older than
 * `PAYMENT_CLAIM_STALE_AFTER_MS` may be retaken; one idempotency key per order replays the mark.
 *
 * Stripe ids stay (erasure still files the customer deletion); `stripeInvoiceOf` refuses the order from here on.
 * Any active staff (H-20260724-initial-gear-policy-sizing); the caller asks for the money step-up.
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
    /** A held counter tap's own time, so the payment lands on its day. */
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
  /** `not_demo` (a real shop goes through {@link recordPaymentOnOpenOrder}); `invalid`. */
  | { ok: false; reason: "not_demo" | "invalid" };

/**
 * Record counter money on a demo shop's open invoice, settled here alone: its Stripe ids are made up, and this takes
 * no provider. `shops.is_demo` is read under a lock in the writing transaction, with the order matched on id and shop.
 * Settled by `settleCounterClaim`.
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

/** An `open` order whose counter claim outlived the refund claim's horizon: its call died. */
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

/** Give a refused or stale counter claim back to Stripe, only while it is still that open claim. */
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

/** Restamp an echo-finished counter claim with the held tap's time, only while it is that settlement. */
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

/** Finish a counter claim on a locked open row; shared by `recordPaymentOnOpenOrder` and Stripe's echo. */
export async function settleCounterClaim(
  tx: AppTransaction,
  current: Order,
  collection: OrderCollection,
  paidAt?: Date,
): Promise<Order | null> {
  if (!orderTransitionAllowed(current.status, "paid", "counter")) return null;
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

/** A paid counter order that never reached Stripe: the only kind that can be voided (ADR 20261009-counter-payments). */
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
 * Void a counter order recorded by mistake (ADR 20261009-counter-payments), locally; owner/manager
 * (H-20260724-staff-role-reach). Zeroes `amount_paid_cents` so Reports drops it. Never an invoice settled at the
 * counter: Stripe cannot un-pay it ({@link isVoidableCounterOrder}).
 */
export async function voidCounterOrder(
  db: AppDb,
  input: { shopId: string; orderId: string; actorPersonId: string },
): Promise<VoidCounterOrderOutcome> {
  if (!(await canPerson(db, input.shopId, input.actorPersonId, "refund"))) {
    return { ok: false, reason: "not_authorized" };
  }
  return voidPaidCounterOrder(db, input.shopId, input.orderId);
}

/** The void with no role check, for `voidCounterOrder` and the bench's undo of a lost-race counter tap. */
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
    if (
      !isVoidableCounterOrder(current) ||
      !orderTransitionAllowed(current.status, "void", "counter")
    )
      return { ok: false, reason: "not_voidable" };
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

/** Tell the integrations an order is void, in the voiding transaction; one key per order. */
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
