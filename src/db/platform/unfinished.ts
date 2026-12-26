/**
 * **One reader for unfinished work**: every row a ledger still
 * owes someone, asked in the attempt grammar of `src/lib/platform/attempts.ts`.
 *
 * A kind is a filter, not a module: `payment_operation` is the intents still in
 * flight past the payment window, `media_deletion` the deletes that failed or
 * died mid-call, `processor_erasure` the erasure halves still owed,
 * `shop_cancellation_refund` the captured seats on cancelled departures,
 * `owed_cancellation_refund` the cancelled seats whose money could not go back by itself, and
 * `failed_refund` the refunds Stripe reversed and nobody has made again. The
 * rule for when each is stuck lives in `ATTEMPT_RULES`, once.
 *
 * Each surface still asks for its own kinds and words them itself: Orders the
 * money (`PayoutLines`), Settings' Data group the erasure halves (`DataGroup`),
 * Today what is loud. There is no staff surface for the notification send
 * queue's parked rows, and there should not be one: operator logging
 * owns those.
 *
 * Every read is shop-scoped in the query, never filtered by a caller: these
 * rows name money and erasures in one shop's Stripe account.
 */

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  not,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type PgColumn, unionAll } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import {
  heldUnattributedRefund,
  immediatePaymentReconciliation,
  isReconciliationHold,
  refundAtStripe,
  SETTLEMENT_ON_CANCELLED_SEAT,
} from "@/db/money/payment-operations";
import { paidOnlyExtras } from "@/db/money/seat-fare";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { allOf, anyOf } from "@/db/platform/conditions";
import { asInstant, asInteger, asOneOf } from "@/db/platform/sql-values";
import type {
  MediaDeletionAttempt,
  PaymentOperationIntent,
  ProcessorErasureObligation,
} from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  includingDeleted,
  includingRemoved,
  mediaDeletionAttempts,
  orders,
  paymentOperationIntents,
  peopleWithRemoved,
  processorErasureObligations,
  stripeRefundFailures,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import type { ShopCurrency } from "@/lib/money/money";
import type { CancelledBy, OwedAfterCancelReason } from "@/lib/money/owed-after-cancel";
import { capturedPaymentStatuses, goesBackToCard } from "@/lib/money/payment-source";
import {
  type LedgerKind,
  raisedOnTodayBefore,
  stuckBefore,
  type UnfinishedKind,
  unfinishedStatuses,
} from "@/lib/platform/attempts";
import { nowDate } from "@/lib/time/clock";

type StuckPaymentOperation = {
  intent: PaymentOperationIntent;
  tripId: string | null;
  tripTitle: string | null;
  personName: string | null;
  paidAfterCancel: { amountCents: number; currency: ShopCurrency } | null;
  canMarkHandled: boolean;
};

/** One seat whose departure the shop cancelled and whose money never went back. */
export type OwedShopCancellationRefund = {
  bookingId: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
  diverName: string;
  /** Null for a counter mark that recorded no amount — staff know what they took. */
  amountCents: number | null;
  currency: string;
  /** Only the deposit was ever captured, so only the deposit is owed back. */
  depositOnly: boolean;
  /** When this money became owed: the trip's `cancelled_at`. */
  since: Date;
};

/** One cancelled seat whose captured money could not go back by itself. */
export type OwedCancellationRefund = {
  bookingId: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
  diverName: string;
  /** Null for a counter mark that recorded no amount. */
  amountCents: number | null;
  currency: string;
  /** Paid by card through Stripe, so "Refund by card" can send it back. */
  byCard: boolean;
  /** Why it is held: money owed back, or a refund-or-keep decision (`src/lib/money/owed-after-cancel.ts`). */
  reason: OwedAfterCancelReason;
  cancelledBy: CancelledBy;
  since: Date;
};

export type FailedRefund = {
  id: string;
  orderId: string | null;
  checkoutId: string | null;
  tripId: string | null;
  tripTitle: string | null;
  diverNames: string[];
  /** Still owed: the failed amount, less whatever has been refunded again since. */
  amountCents: number;
  currency: string;
  /** Stripe's code for why, narrowed by `refundFailureReasonOf`; null when Stripe gave none. */
  failureReason: string | null;
  failedAt: Date;
};

/** What each kind's filter returns. */
export type UnfinishedRows = {
  payment_operation: StuckPaymentOperation;
  media_deletion: MediaDeletionAttempt;
  processor_erasure: ProcessorErasureObligation;
  shop_cancellation_refund: OwedShopCancellationRefund;
  owed_cancellation_refund: OwedCancellationRefund;
  failed_refund: FailedRefund;
};

export type UnfinishedOptions = {
  /**
   * Rows that became unfinished before this count. Defaults to the kind's own
   * window from the app clock (`stuckBefore`); Today passes its own `now`
   * through `raisedOnTodayBefore`, and tests inject a fixed date. `null` reads
   * with no window. Owed erasures and failed refunds take no cutoff at all:
   * they are listed at any age, whatever a caller passes.
   */
  olderThan?: Date | null;
  /** How many rows one read returns. The money queues are panels, not ledgers. */
  limit?: number;
  /**
   * `payment_operation` only: leave out the dashboard refunds held for staff
   * to match to a seat. The Orders index lists those in a queue of their own
   * (`listUnattributedRefunds`); Today keeps counting them.
   */
  withoutUnattributedRefunds?: boolean;
};

/**
 * The grammar's question asked of one ledger's columns: a status the kind
 * lists at any age, or a status in flight since before `olderThan`.
 */
function ledgerUnfinished(
  kind: LedgerKind,
  status: PgColumn,
  since: PgColumn,
  olderThan: Date | null,
): SQL {
  const { windowed, always } = unfinishedStatuses(kind);
  const clauses: SQL[] = [];
  if (always.length > 0) clauses.push(inArray(status, always));
  if (windowed.length > 0) {
    clauses.push(
      olderThan
        ? allOf(inArray(status, windowed), lt(since, olderThan))
        : inArray(status, windowed),
    );
  }
  // An empty `or()` is no filter at all: every row of the shop, done ones
  // included. A kind that lists nothing is a mistake in ATTEMPT_RULES.
  const [first, ...rest] = clauses;
  if (!first) throw new Error(`unfinished: ${kind} lists no status`);
  return anyOf(first, ...rest);
}

/**
 * The media-deletion filter without a shop, for the bounded cross-shop retry
 * pass (`retryPendingMediaDeletions`). Every other read goes through
 * {@link listUnfinished}.
 */
export function unfinishedMediaDeletionWhere(olderThan: Date | null): SQL {
  return ledgerUnfinished(
    "media_deletion",
    mediaDeletionAttempts.status,
    mediaDeletionAttempts.createdAt,
    olderThan,
  );
}

type KindReader<K extends UnfinishedKind> = (
  db: AppDb,
  shopId: string,
  olderThan: Date | null,
  options: UnfinishedOptions,
) => Promise<UnfinishedRows[K][]>;

/**
 * Intents still `started` past the payment window: the process died mid-call,
 * or between the call succeeding and the local write that should have
 * followed. These are the "orphaned or indeterminate" operations CR-005
 * requires be owner-visible rather than silently stuck forever; staff check
 * the intent's `stripeObjectId` (if any) against the Stripe dashboard and
 * reconcile by hand.
 */
const paymentOperations: KindReader<"payment_operation"> = async (
  db,
  shopId,
  olderThan,
  options,
) => {
  const intents = await db
    .select()
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        or(
          ledgerUnfinished(
            "payment_operation",
            paymentOperationIntents.status,
            paymentOperationIntents.startedAt,
            olderThan,
          ),
          immediatePaymentReconciliation(),
        ),
        options.withoutUnattributedRefunds ? not(heldUnattributedRefund()) : undefined,
      ),
    );
  if (intents.length === 0) return [];

  // Batched lookups, not a join: a checkout_session intent's trip, a
  // bookingId intent's booking->trip/person, and an invoice/refund intent's
  // order->person live on different tables, and only one of these
  // references is ever set per intent (schema.ts comment). Every lookup is
  // scoped to shopId too — belt-and-suspenders alongside every caller
  // already validating a referenced row's shop before it's ever recorded on
  // an intent (payment-operations.test.ts's cross-shop test covers that).
  //
  // Two phases: checkout/order/booking ids resolve first (phase one), since
  // a booking or checkout can itself point at a trip that isn't on any
  // intent directly — the trips query (phase two) has to wait for those
  // results to know the full set of trip ids it needs.
  const checkoutIds = [
    ...new Set(intents.flatMap((intent) => (intent.checkoutId ? [intent.checkoutId] : []))),
  ];
  const orderIds = [
    ...new Set(intents.flatMap((intent) => (intent.orderId ? [intent.orderId] : []))),
  ];
  const bookingIds = [
    ...new Set(intents.flatMap((intent) => (intent.bookingId ? [intent.bookingId] : []))),
  ];

  const [checkoutRows, orderRows, bookingRows] = await Promise.all([
    checkoutIds.length
      ? db
          .select({ id: checkoutsOfEitherPurpose.id, tripId: checkoutsOfEitherPurpose.tripId })
          .from(checkoutsOfEitherPurpose)
          .where(
            and(
              inArray(checkoutsOfEitherPurpose.id, checkoutIds),
              eq(checkoutsOfEitherPurpose.shopId, shopId),
            ),
          )
      : [],
    orderIds.length
      ? db
          .select({ id: orders.id, personId: orders.personId })
          .from(orders)
          .where(and(inArray(orders.id, orderIds), eq(orders.shopId, shopId)))
      : [],
    bookingIds.length
      ? db
          .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
          .from(bookings)
          .where(and(inArray(bookings.id, bookingIds), eq(bookings.shopId, shopId)))
      : [],
  ]);
  const tripIdByCheckoutId = new Map(checkoutRows.map((row) => [row.id, row.tripId]));
  const personIdByOrderId = new Map(orderRows.map((row) => [row.id, row.personId]));
  const tripIdByBookingId = new Map(bookingRows.map((row) => [row.id, row.tripId]));
  const personIdByBookingId = new Map(bookingRows.map((row) => [row.id, row.personId]));

  const tripIds = [
    ...new Set([
      ...intents.flatMap((intent) => (intent.tripId ? [intent.tripId] : [])),
      ...checkoutRows.map((row) => row.tripId),
      ...bookingRows.map((row) => row.tripId),
    ]),
  ];
  const personIds = [
    ...new Set([
      ...orderRows.flatMap((row) => (row.personId ? [row.personId] : [])),
      ...bookingRows.map((row) => row.personId),
    ]),
  ];
  const [tripRows, personRows] = await Promise.all([
    tripIds.length
      ? db
          .select({ id: trips.id, title: trips.title })
          .from(trips)
          .where(and(inArray(trips.id, tripIds), eq(trips.shopId, shopId)))
      : [],
    personIds.length
      ? db
          .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
          .from(includingRemoved(peopleWithRemoved))
          .where(
            and(inArray(peopleWithRemoved.id, personIds), eq(peopleWithRemoved.shopId, shopId)),
          )
      : [],
  ]);
  const tripTitleById = new Map(tripRows.map((row) => [row.id, row.title]));
  const personNameById = new Map(personRows.map((row) => [row.id, row.fullName]));
  const heldOnCancelledSeat = (intent: PaymentOperationIntent) =>
    intent.errorMessage === SETTLEMENT_ON_CANCELLED_SEAT && intent.amountCents !== null;
  const currency = intents.some(heldOnCancelledSeat) ? await getShopCurrency(db, shopId) : null;

  return intents.map((intent) => {
    const tripId =
      intent.tripId ??
      (intent.checkoutId ? tripIdByCheckoutId.get(intent.checkoutId) : undefined) ??
      (intent.bookingId ? tripIdByBookingId.get(intent.bookingId) : undefined);
    const personId =
      (intent.orderId ? personIdByOrderId.get(intent.orderId) : undefined) ??
      (intent.bookingId ? personIdByBookingId.get(intent.bookingId) : undefined);
    return {
      intent,
      tripId: tripId ?? null,
      tripTitle: tripId ? (tripTitleById.get(tripId) ?? null) : null,
      personName: personId ? (personNameById.get(personId) ?? null) : null,
      paidAfterCancel:
        currency && intent.amountCents !== null && heldOnCancelledSeat(intent)
          ? { amountCents: intent.amountCents, currency }
          : null,
      canMarkHandled: isReconciliationHold(intent),
    };
  });
};

/** Deletes an owner needs to see and can retry: the panel in Settings' Data group. */
const mediaDeletions: KindReader<"media_deletion"> = async (db, shopId, olderThan) =>
  db
    .select()
    .from(mediaDeletionAttempts)
    .where(and(eq(mediaDeletionAttempts.shopId, shopId), unfinishedMediaDeletionWhere(olderThan)))
    .orderBy(
      mediaDeletionAttempts.createdAt,
      asc(mediaDeletionAttempts.url),
      asc(mediaDeletionAttempts.id),
    );

/**
 * This shop's still-owed erasure obligations, oldest first: the panel in
 * Settings' Data group. An obligation names a record in one shop's Stripe
 * account and has no business being readable from another's.
 */
const processorErasures: KindReader<"processor_erasure"> = async (db, shopId) =>
  db
    .select()
    .from(processorErasureObligations)
    .where(
      and(
        eq(processorErasureObligations.shopId, shopId),
        ledgerUnfinished(
          "processor_erasure",
          processorErasureObligations.status,
          processorErasureObligations.createdAt,
          null,
        ),
      ),
    )
    .orderBy(
      asc(processorErasureObligations.createdAt),
      asc(processorErasureObligations.target),
      asc(processorErasureObligations.externalId),
      asc(processorErasureObligations.id),
    );

/** How many owed refunds one read returns. A panel, not a ledger. */
const OWED_REFUND_LIMIT = 50;

/**
 * Money the shop owes divers for departures it cancelled and could not refund
 * automatically.
 *
 * There is no `refund_owed` column and there should not be one. This residue is
 * *derivable* — a seat still holding a capture on a trip that no longer exists —
 * and a stored flag would have to be reconciled with Stripe every time a staff
 * member handed the cash back, which is exactly the drift a queue like this is
 * meant to remove.
 *
 * The predicate mirrors `refundBookingsForShopCancelledTrip`'s own set, seat for
 * seat, so this lists precisely what that cascade left behind and nothing else.
 * In particular it excludes a **cancelled booking**, and that exclusion is
 * load-bearing rather than incidental: a diver who cancelled inside no window
 * forfeited their fare and still reads `paid`, and the shop does not owe them
 * anything just because the departure was later called off
 * (ADR 20260813-shop-cancellation-refunds-itself).
 *
 * A seat that *was* refunded reads `refunded`, not `paid`, so it never appears —
 * the obvious way to get this wrong.
 *
 * Newest money first, so the seat a shop is most likely to be asked about is on
 * top.
 */
/** The captured seats on the shop's cancelled departures, newest money first. */
function shopCancellationRefundQuery(
  db: AppDb,
  shopId: string,
  olderThan: Date | null,
  limit: number,
) {
  return (
    db
      .select({
        kind: sql`'shop_cancellation_refund'`.mapWith(asOneOf(OWED_SEAT_REFUND_KINDS)).as("kind"),
        bookingId: bookings.id,
        tripId: tripsWithDeleted.id,
        tripTitle: tripsWithDeleted.title,
        tripStartsAt: tripsWithDeleted.startsAt,
        diverName: peopleWithRemoved.fullName,
        amountCents: bookingPayments.amountCents,
        currency: bookingPayments.currency,
        paymentStatus: bookingPayments.status,
        paidOnlyExtras: paidOnlyExtras.as("paid_only_extras"),
        provider: bookingPayments.provider,
        alsoByHand: bookingPayments.alsoByHand,
        providerRef: bookingPayments.providerRef,
        owedReason: bookings.cancellationRefundOwedReason,
        owedBy: bookings.cancellationRefundOwedBy,
        // When the money became owed, which is when the shop called the trip off
        // -- not when the diver paid.
        since: sql`${tripsWithDeleted.cancelledAt}`.mapWith(asInstant).as("since"),
      })
      .from(bookingPayments)
      .innerJoin(bookings, eq(bookings.id, bookingPayments.bookingId))
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
      .where(
        and(
          eq(bookingPayments.shopId, shopId),
          inArray(bookingPayments.status, [...capturedPaymentStatuses]),
          eq(tripsWithDeleted.status, "cancelled"),
          // The forfeit carve-out — see the doc comment above.
          seatNotCancelled,
          olderThan ? lt(tripsWithDeleted.cancelledAt, olderThan) : undefined,
        ),
      )
      // Refunds owed on one cancelled trip share its cancellation time; the
      // diver's name, then the id, break that tie so the limit always keeps the
      // same rows in the same order.
      .orderBy(
        desc(tripsWithDeleted.cancelledAt),
        asc(peopleWithRemoved.fullName),
        asc(bookingPayments.id),
      )
      .limit(limit)
  );
}

const shopCancellationRefunds: KindReader<"shop_cancellation_refund"> = async (
  db,
  shopId,
  olderThan,
  options,
) =>
  (
    await shopCancellationRefundQuery(db, shopId, olderThan, options.limit ?? OWED_REFUND_LIMIT)
  ).map(toShopCancellationRefund);

const OWED_SEAT_REFUND_KINDS = ["shop_cancellation_refund", "owed_cancellation_refund"] as const;
type OwedSeatRefundRow = Awaited<ReturnType<typeof shopCancellationRefundQuery>>[number];

function toShopCancellationRefund({
  kind: _kind,
  paymentStatus,
  paidOnlyExtras: onlyExtras,
  provider: _provider,
  alsoByHand: _alsoByHand,
  providerRef: _providerRef,
  owedReason: _owedReason,
  owedBy: _owedBy,
  ...row
}: OwedSeatRefundRow): OwedShopCancellationRefund {
  return { ...row, depositOnly: paymentStatus === "deposit_paid" && !onlyExtras };
}

const QUEUE_LIMIT = 50;

/**
 * Cancelled seats marked as owing money back (`src/features/money/owed-cancellation-refunds.ts`)
 * that still hold captured money. A seat refunded by any path reads `refunded` and drops out, mark or not.
 * Its columns match `shopCancellationRefundQuery`'s, so Today reads both in one statement.
 */
function owedCancellationRefundQuery(db: AppDb, shopId: string, limit: number) {
  return db
    .select({
      kind: sql`'owed_cancellation_refund'`.mapWith(asOneOf(OWED_SEAT_REFUND_KINDS)).as("kind"),
      bookingId: bookings.id,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
      diverName: peopleWithRemoved.fullName,
      amountCents: bookingPayments.amountCents,
      currency: bookingPayments.currency,
      paymentStatus: bookingPayments.status,
      paidOnlyExtras: paidOnlyExtras.as("paid_only_extras"),
      provider: bookingPayments.provider,
      alsoByHand: bookingPayments.alsoByHand,
      providerRef: bookingPayments.providerRef,
      owedReason: bookings.cancellationRefundOwedReason,
      owedBy: bookings.cancellationRefundOwedBy,
      since: sql`coalesce(${bookings.cancellationRefundOwedAt}, ${tripsWithDeleted.startsAt})`
        .mapWith(asInstant)
        .as("since"),
    })
    .from(bookings)
    .innerJoin(bookingPayments, eq(bookingPayments.bookingId, bookings.id))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.status, "cancelled"),
        not(isNull(bookings.cancellationRefundOwedAt)),
        inArray(bookingPayments.status, [...capturedPaymentStatuses]),
        notExists(
          db
            .select({ id: paymentOperationIntents.id })
            .from(paymentOperationIntents)
            .where(
              and(
                eq(paymentOperationIntents.shopId, shopId),
                eq(paymentOperationIntents.bookingId, bookings.id),
                refundAtStripe(),
              ),
            ),
        ),
      ),
    )
    .orderBy(
      desc(bookings.cancellationRefundOwedAt),
      asc(peopleWithRemoved.fullName),
      asc(bookings.id),
    )
    .limit(limit);
}

function toOwedCancellationRefund({
  kind: _kind,
  paymentStatus: _paymentStatus,
  paidOnlyExtras: _paidOnlyExtras,
  provider,
  alsoByHand,
  providerRef,
  owedReason,
  owedBy,
  ...row
}: OwedSeatRefundRow): OwedCancellationRefund {
  return {
    ...row,
    byCard: goesBackToCard({ provider, alsoByHand, providerRef }),
    // The mark is set whole (`bookings_owed_after_cancel_is_whole`), so a listed seat has both.
    reason: owedReason ?? "refund_failed",
    cancelledBy: owedBy ?? "diver",
  };
}

const owedCancellationRefunds: KindReader<"owed_cancellation_refund"> = async (
  db,
  shopId,
  _olderThan,
  options,
) =>
  (await owedCancellationRefundQuery(db, shopId, options.limit ?? QUEUE_LIMIT)).map(
    toOwedCancellationRefund,
  );

/**
 * **Both kinds of money owed back on a cancelled seat, in one statement**: the shop called the
 * trip off, or the diver canceled and the refund needed a person. Today's owner wave reads them
 * together, as of its own `now`; each half keeps its own order and limit, and the shop's
 * cancellations Today's cutoff (`raisedOnTodayBefore`).
 */
export async function listOwedSeatRefunds(
  db: AppDb,
  shopId: string,
  now: Date,
): Promise<{
  shopCancellation: OwedShopCancellationRefund[];
  owedAfterCancel: OwedCancellationRefund[];
}> {
  const rows = await unionAll(
    shopCancellationRefundQuery(
      db,
      shopId,
      raisedOnTodayBefore("shop_cancellation_refund", now),
      OWED_REFUND_LIMIT,
    ),
    owedCancellationRefundQuery(db, shopId, QUEUE_LIMIT),
  );
  return {
    shopCancellation: rows
      .filter((row) => row.kind === "shop_cancellation_refund")
      .map(toShopCancellationRefund),
    owedAfterCancel: rows
      .filter((row) => row.kind === "owed_cancellation_refund")
      .map(toOwedCancellationRefund),
  };
}

/**
 * The Orders index queue: refunds that failed and have not been made again.
 * Money captured after its checkout closed is left to its own queue
 * (`listPaidAfterCloseCheckouts`), which already owes it.
 */
const failedRefunds: KindReader<"failed_refund"> = async (db, shopId, _olderThan, options) => {
  const targetRefunded =
    sql`coalesce(${orders.refundedCents}, ${checkoutsOfEitherPurpose.refundedCents}, 0)`.mapWith(
      asInteger,
    );
  const rows = await db
    .select({
      id: stripeRefundFailures.id,
      orderId: stripeRefundFailures.orderId,
      checkoutId: stripeRefundFailures.checkoutId,
      bookingId: stripeRefundFailures.bookingId,
      orderPersonId: orders.personId,
      orderBookingId: orders.bookingId,
      checkoutTripId: checkoutsOfEitherPurpose.tripId,
      amountCents: stripeRefundFailures.amountCents,
      owedUntil: stripeRefundFailures.owedUntilRefundedCents,
      refundedNow: targetRefunded,
      currency: stripeRefundFailures.currency,
      failureReason: stripeRefundFailures.failureReason,
      failedAt: stripeRefundFailures.failedAt,
    })
    .from(stripeRefundFailures)
    .leftJoin(orders, and(eq(orders.id, stripeRefundFailures.orderId), eq(orders.shopId, shopId)))
    .leftJoin(
      checkoutsOfEitherPurpose,
      and(
        eq(checkoutsOfEitherPurpose.id, stripeRefundFailures.checkoutId),
        eq(checkoutsOfEitherPurpose.shopId, shopId),
      ),
    )
    .where(
      and(
        eq(stripeRefundFailures.shopId, shopId),
        isNull(checkoutsOfEitherPurpose.paidAfterCloseAt),
        sql`${targetRefunded} < ${stripeRefundFailures.owedUntilRefundedCents}`,
      ),
    )
    .orderBy(
      asc(stripeRefundFailures.failedAt),
      asc(stripeRefundFailures.amountCents),
      asc(stripeRefundFailures.id),
    )
    .limit(options.limit ?? QUEUE_LIMIT);
  if (rows.length === 0) return [];

  // Whose money: the seat the failure restored, the order's customer, or
  // everyone the checkout covered.
  const checkoutIds = rows.flatMap((row) =>
    row.checkoutId && !row.bookingId ? [row.checkoutId] : [],
  );
  const seatIds = rows.flatMap((row) => [row.bookingId, row.orderBookingId].filter(isString));
  const personIds = rows.flatMap((row) => (row.orderPersonId ? [row.orderPersonId] : []));
  const [checkoutSeats, seats, persons] = await Promise.all([
    checkoutIds.length
      ? db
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
          .orderBy(asc(bookings.createdAt), asc(peopleWithRemoved.fullName), asc(bookings.id))
      : [],
    seatIds.length
      ? db
          .select({
            id: bookings.id,
            tripId: bookings.tripId,
            fullName: peopleWithRemoved.fullName,
          })
          .from(bookings)
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
          )
          .where(and(eq(bookings.shopId, shopId), inArray(bookings.id, seatIds)))
      : [],
    personIds.length
      ? db
          .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
          .from(includingRemoved(peopleWithRemoved))
          .where(
            and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, personIds)),
          )
      : [],
  ]);
  const seatById = new Map(seats.map((seat) => [seat.id, seat]));
  const personById = new Map(persons.map((person) => [person.id, person.fullName]));
  const namesByCheckout = new Map<string, string[]>();
  for (const { checkoutId, fullName } of checkoutSeats) {
    namesByCheckout.set(checkoutId, [...(namesByCheckout.get(checkoutId) ?? []), fullName]);
  }
  const tripIds = [
    ...new Set([
      ...rows.flatMap((row) => (row.checkoutTripId ? [row.checkoutTripId] : [])),
      ...seats.map((seat) => seat.tripId),
    ]),
  ];
  const tripRows = tripIds.length
    ? await db
        .select({ id: tripsWithDeleted.id, title: tripsWithDeleted.title })
        .from(includingDeleted(tripsWithDeleted))
        .where(and(eq(tripsWithDeleted.shopId, shopId), inArray(tripsWithDeleted.id, tripIds)))
    : [];
  const tripTitle = new Map(tripRows.map((trip) => [trip.id, trip.title]));

  return rows.map((row) => {
    const seat = seatById.get(row.bookingId ?? row.orderBookingId ?? "");
    const tripId = row.checkoutTripId ?? seat?.tripId ?? null;
    const diverNames = seat
      ? [seat.fullName]
      : row.orderPersonId
        ? [personById.get(row.orderPersonId) ?? ""].filter(Boolean)
        : (namesByCheckout.get(row.checkoutId ?? "") ?? []);
    return {
      id: row.id,
      orderId: row.orderId,
      checkoutId: row.checkoutId,
      tripId,
      tripTitle: tripId ? (tripTitle.get(tripId) ?? null) : null,
      diverNames,
      amountCents: Math.min(row.amountCents, row.owedUntil - row.refundedNow),
      currency: row.currency,
      failureReason: row.failureReason,
      failedAt: row.failedAt,
    };
  });
};

function isString(value: string | null): value is string {
  return value !== null;
}

const READERS: { [K in UnfinishedKind]: KindReader<K> } = {
  payment_operation: paymentOperations,
  media_deletion: mediaDeletions,
  processor_erasure: processorErasures,
  shop_cancellation_refund: shopCancellationRefunds,
  owed_cancellation_refund: owedCancellationRefunds,
  failed_refund: failedRefunds,
};

/** One kind's unfinished rows for one shop. */
export async function listUnfinished<K extends UnfinishedKind>(
  db: AppDb,
  shopId: string,
  kind: K,
  options: UnfinishedOptions = {},
): Promise<UnfinishedRows[K][]> {
  const olderThan =
    options.olderThan === undefined ? stuckBefore(kind, nowDate()) : options.olderThan;
  return READERS[kind](db, shopId, olderThan, options);
}

/**
 * Several kinds in one call, each with its own options: a surface names the
 * kinds it shows and gets each back under its own key.
 */
export async function readUnfinished<K extends UnfinishedKind>(
  db: AppDb,
  shopId: string,
  kinds: { [P in K]: UnfinishedOptions },
): Promise<{ [P in K]: UnfinishedRows[P][] }> {
  const asked: Partial<Record<UnfinishedKind, UnfinishedOptions>> = kinds;
  const read = async <P extends UnfinishedKind>(kind: P) => {
    const options = asked[kind];
    return options ? listUnfinished(db, shopId, kind, options) : [];
  };
  const [payments, media, erasures, shopCancelled, owed, failed] = await Promise.all([
    read("payment_operation"),
    read("media_deletion"),
    read("processor_erasure"),
    read("shop_cancellation_refund"),
    read("owed_cancellation_refund"),
    read("failed_refund"),
  ]);
  const everyKind: { [P in UnfinishedKind]: UnfinishedRows[P][] } = {
    payment_operation: payments,
    media_deletion: media,
    processor_erasure: erasures,
    shop_cancellation_refund: shopCancelled,
    owed_cancellation_refund: owed,
    failed_refund: failed,
  };
  return everyKind;
}
