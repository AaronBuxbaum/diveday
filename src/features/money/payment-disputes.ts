import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { recordCheckoutCollection, recordOrderCollection } from "@/db/money/collection-ledger";
import { findStripePaymentTarget } from "@/db/money/stripe-payment-targets";
import { lockedTipFor, recordTipLostDispute } from "@/db/money/tip-reversals";
import type { PaymentDispute } from "@/db/schema/index";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  includingDeleted,
  includingRemoved,
  orders,
  paymentDisputes,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { isUuid } from "@/lib/platform/uuid";

/**
 * Stripe's dispute statuses that mean the bank has decided, or the inquiry is
 * over. Anything else — including a status Stripe adds later — reads as still
 * open, which is the direction to fail: an owner shown a decided dispute
 * checks Stripe and finds it closed; one never shown an open dispute misses
 * the evidence deadline and loses the money.
 */
const CLOSED_DISPUTE_STATUSES: ReadonlySet<string> = new Set([
  "won",
  "lost",
  "warning_closed",
  "prevented",
]);

export type DisputeEvent = {
  /** The event's own `account`. */
  stripeAccountId: string;
  /** Stripe's event `type`: `charge.dispute.created`, `.updated` or `.closed`. */
  eventType: string;
  /** The event's `created` time — the ordering key, never delivery order. */
  occurredAt: Date;
  dispute: {
    id: string;
    paymentIntentId: string;
    amountCents: number;
    currency: string;
    reason: string | null;
    status: string;
    evidenceDueBy: Date | null;
    createdAt: Date;
  };
};

export type DisputeOutcome =
  | { status: "recorded"; dispute: PaymentDispute }
  /** An older event than one already applied — nothing written. */
  | { status: "stale" }
  /** A charge DiveDay never raised; not DiveDay's to show. */
  | { status: "not_found" };

/**
 * **Record a card dispute against the order or checkout it is about** (ADR
 * 20261009-stripe-reversals-reach-diveday), from any `charge.dispute.*` event.
 *
 * One row per Stripe dispute, upserted. Ordered by the event's `created` time
 * under the row's own conflict target: an `updated` that Stripe delivers after
 * the `closed` it preceded never reopens the dispute, and a replay changes
 * nothing. `closed_at` keeps the first close it saw.
 *
 * Never moves money and never touches the order's balance or a seat's
 * payment. A close with status `lost` writes the **reversal line**
 * (`reversed_at`): money the bank took back,
 * read on the order page ({@link listLostDisputes}) and in Reports' money out,
 * beside what was paid rather than instead of it. The first lost close sets it
 * and nothing moves it, so a replay writes no second reversal.
 */
export async function recordStripeDispute(
  db: DbExecutor,
  event: DisputeEvent,
  lookup?: PaymentSourceLookup,
): Promise<DisputeOutcome> {
  const target = await findStripePaymentTarget(
    db,
    { stripeAccountId: event.stripeAccountId, paymentIntentId: event.dispute.paymentIntentId },
    lookup,
  );
  if (target.kind === "none") return { status: "not_found" };
  const shopId = target.kind === "order" ? target.order.shopId : target.checkout.shopId;

  const closed =
    event.eventType === "charge.dispute.closed" ||
    CLOSED_DISPUTE_STATUSES.has(event.dispute.status);
  const lost = event.dispute.status === "lost";
  const row = {
    shopId,
    stripeAccountId: event.stripeAccountId,
    stripeDisputeId: event.dispute.id,
    stripePaymentIntentId: event.dispute.paymentIntentId,
    orderId: target.kind === "order" ? target.order.id : null,
    checkoutId: target.kind === "order" ? null : target.checkout.id,
    amountCents: event.dispute.amountCents,
    currency: event.dispute.currency,
    reason: event.dispute.reason,
    status: event.dispute.status,
    evidenceDueBy: event.dispute.evidenceDueBy,
    openedAt: event.dispute.createdAt,
    closedAt: closed ? event.occurredAt : null,
    reversedAt: lost ? event.occurredAt : null,
    lastEventAt: event.occurredAt,
    updatedAt: event.occurredAt,
  };
  const write = async (executor: AppDb | AppTransaction) => {
    const [written] = await executor
      .insert(paymentDisputes)
      .values(row)
      .onConflictDoUpdate({
        target: paymentDisputes.stripeDisputeId,
        set: {
          amountCents: row.amountCents,
          reason: row.reason,
          status: row.status,
          evidenceDueBy: row.evidenceDueBy,
          // Cleared only by a strictly newer event (the guard below refuses an
          // equal-time update to a closed row), so a close is never undone by
          // an `updated` Stripe stamped in the same second.
          closedAt: closed
            ? sql`coalesce(${paymentDisputes.closedAt}, ${row.closedAt})`
            : sql`null`,
          // A reversal, once written, stays where it was written.
          reversedAt: sql`coalesce(${paymentDisputes.reversedAt}, ${row.reversedAt})`,
          lastEventAt: row.lastEventAt,
          updatedAt: row.updatedAt,
        },
        // Never let an older event overwrite a newer one, and never let a row
        // move to another shop's account: the dispute id is Stripe's, but the
        // account is the event's own statement of whose it is.
        //
        // Same-second events are ambiguous — Stripe's `created` has one-second
        // resolution — so an equal time may only *close* a dispute or touch one
        // still open; it never reopens one already decided.
        setWhere: and(
          closed
            ? sql`${paymentDisputes.lastEventAt} <= ${row.lastEventAt}`
            : sql`(${paymentDisputes.lastEventAt} < ${row.lastEventAt} or (${paymentDisputes.lastEventAt} = ${row.lastEventAt} and ${paymentDisputes.closedAt} is null))`,
          eq(paymentDisputes.stripeAccountId, row.stripeAccountId),
        ),
      })
      .returning();
    return written;
  };

  if (target.kind === "tip") {
    // A tip lost in a dispute stops counting toward the crew's split, once:
    // the lock on the tip, then the dispute's own first reversal.
    const written = await db.transaction(async (tx) => {
      const tip = await lockedTipFor(tx, target.checkout.id);
      if (!tip) return undefined;
      const [before] = await tx
        .select({ reversedAt: paymentDisputes.reversedAt })
        .from(paymentDisputes)
        .where(eq(paymentDisputes.stripeDisputeId, event.dispute.id))
        .limit(1);
      const saved = await write(tx);
      if (saved && lost && !before?.reversedAt) {
        await recordTipLostDispute(tx, tip, event.dispute.amountCents);
      }
      return saved;
    });
    return written ? { status: "recorded", dispute: written } : { status: "stale" };
  }

  const written = await db.transaction(async (tx) => {
    const { source, sourceId, recordCollection } =
      target.kind === "order"
        ? { source: orders, sourceId: target.order.id, recordCollection: recordOrderCollection }
        : {
            source: checkoutsOfEitherPurpose,
            sourceId: target.checkout.id,
            recordCollection: recordCheckoutCollection,
          };
    await tx
      .select({ id: source.id })
      .from(source)
      .where(and(eq(source.shopId, shopId), eq(source.id, sourceId)))
      .for("update");
    const saved = await write(tx);
    await recordCollection(tx, shopId, sourceId);
    return saved;
  });
  return written ? { status: "recorded", dispute: written } : { status: "stale" };
}

/** One undecided dispute, as Today and the order page show it. */
export type OpenPaymentDispute = {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  evidenceDueBy: Date | null;
  orderId: string | null;
  /** The departure a checkout's seats were on; null for an order. */
  tripId: string | null;
  tripTitle: string | null;
  /** The order's customer, or the first diver on a checkout. */
  personName: string | null;
};

/**
 * A shop's undecided disputes, soonest evidence deadline first (a dispute
 * with no deadline last). Bounded like every other back-office read.
 */
export async function listOpenPaymentDisputes(
  db: AppDb,
  shopId: string,
  options: { orderId?: string; limit?: number } = {},
): Promise<OpenPaymentDispute[]> {
  const rows = await db
    .select({
      dispute: paymentDisputes,
      orderPersonName: peopleWithRemoved.fullName,
      checkoutTripId: checkoutsOfEitherPurpose.tripId,
    })
    .from(paymentDisputes)
    .leftJoin(
      orders,
      and(eq(orders.id, paymentDisputes.orderId), eq(orders.shopId, paymentDisputes.shopId)),
    )
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, orders.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .leftJoin(
      checkoutsOfEitherPurpose,
      and(
        eq(checkoutsOfEitherPurpose.id, paymentDisputes.checkoutId),
        eq(checkoutsOfEitherPurpose.shopId, paymentDisputes.shopId),
      ),
    )
    .where(
      and(
        eq(paymentDisputes.shopId, shopId),
        isNull(paymentDisputes.closedAt),
        ...(options.orderId ? [eq(paymentDisputes.orderId, options.orderId)] : []),
      ),
    )
    .orderBy(
      sql`${paymentDisputes.evidenceDueBy} asc nulls last`,
      asc(paymentDisputes.openedAt),
      asc(paymentDisputes.stripeDisputeId),
    )
    .limit(options.limit ?? 50);

  // The trip and a diver's name for checkout disputes, batched: a checkout
  // covers a party, and the first seat's diver is the name a desk recognizes.
  const checkoutIds = rows.flatMap((row) =>
    row.dispute.checkoutId ? [row.dispute.checkoutId] : [],
  );
  const tripIds = rows.flatMap((row) => (row.checkoutTripId ? [row.checkoutTripId] : []));
  const [divers, tripRows] = await Promise.all([
    checkoutIds.length === 0
      ? []
      : db
          .select({
            checkoutId: checkoutBookingsOfEitherPurpose.checkoutId,
            fullName: peopleWithRemoved.fullName,
          })
          .from(checkoutBookingsOfEitherPurpose)
          .innerJoin(
            bookings,
            and(
              eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId),
              eq(bookings.shopId, shopId),
            ),
          )
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
          )
          .where(
            and(
              eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
              inArray(checkoutBookingsOfEitherPurpose.checkoutId, checkoutIds),
            ),
          )
          .orderBy(asc(checkoutBookingsOfEitherPurpose.id)),
    tripIds.length === 0
      ? []
      : db
          .select({ id: tripsWithDeleted.id, title: tripsWithDeleted.title })
          .from(includingDeleted(tripsWithDeleted))
          .where(and(eq(tripsWithDeleted.shopId, shopId), inArray(tripsWithDeleted.id, tripIds))),
  ]);
  const diverByCheckout = new Map<string, string>();
  for (const diver of divers) {
    if (!diverByCheckout.has(diver.checkoutId))
      diverByCheckout.set(diver.checkoutId, diver.fullName);
  }
  const titleByTrip = new Map(tripRows.map((trip) => [trip.id, trip.title]));

  return rows.map(({ dispute, orderPersonName, checkoutTripId }) => ({
    id: dispute.id,
    amountCents: dispute.amountCents,
    currency: dispute.currency,
    status: dispute.status,
    evidenceDueBy: dispute.evidenceDueBy,
    orderId: dispute.orderId,
    tripId: checkoutTripId,
    tripTitle: checkoutTripId ? (titleByTrip.get(checkoutTripId) ?? null) : null,
    personName: dispute.checkoutId
      ? (diverByCheckout.get(dispute.checkoutId) ?? null)
      : orderPersonName,
  }));
}

/** A dispute the shop lost: the reversal line the order page shows. */
export type LostPaymentDispute = {
  id: string;
  amountCents: number;
  currency: string;
  orderId: string | null;
  checkoutId: string | null;
  reversedAt: Date;
};

/** A shop's lost disputes, oldest reversal first, optionally for one order. */
export async function listLostDisputes(
  db: AppDb,
  shopId: string,
  options: { orderId?: string } = {},
): Promise<LostPaymentDispute[]> {
  if (!isUuid(shopId) || (options.orderId !== undefined && !isUuid(options.orderId))) return [];
  const rows = await db
    .select({
      id: paymentDisputes.id,
      amountCents: paymentDisputes.amountCents,
      currency: paymentDisputes.currency,
      orderId: paymentDisputes.orderId,
      checkoutId: paymentDisputes.checkoutId,
      reversedAt: paymentDisputes.reversedAt,
    })
    .from(paymentDisputes)
    .where(
      and(
        eq(paymentDisputes.shopId, shopId),
        isNotNull(paymentDisputes.reversedAt),
        ...(options.orderId ? [eq(paymentDisputes.orderId, options.orderId)] : []),
      ),
    )
    .orderBy(asc(paymentDisputes.reversedAt), asc(paymentDisputes.stripeDisputeId))
    .limit(50);
  return rows.flatMap((row) => (row.reversedAt ? [{ ...row, reversedAt: row.reversedAt }] : []));
}
