import { and, asc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import {
  awaitingStripeReconciliation,
  idempotencyKeyFor,
  markPaymentOperationUnanswered,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { fareCheckouts } from "@/db/schema";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  includingDeleted,
  includingRemoved,
  paymentOperationIntents,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/**
 * The staff side of `paid_after_close_*`: no automatic refund, so a human sees the money before it
 * moves back. Owed until `refunded_cents` reaches what was captured.
 */

const QUEUE_LIMIT = 50;

export type PaidAfterCloseCheckout = {
  checkoutId: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
  /** Everyone the session was for, in booking order. */
  diverNames: string[];
  /** Still owed back: captured, less what has been refunded. */
  amountCents: number;
  currency: string;
  paidAt: Date;
};

const stillOwed = sql`${fareCheckouts.refundedCents} < ${fareCheckouts.paidAfterCloseCents}`;

export async function listPaidAfterCloseCheckouts(
  db: AppDb,
  shopId: string,
): Promise<PaidAfterCloseCheckout[]> {
  const rows = await db
    .select({
      checkoutId: fareCheckouts.id,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
      capturedCents: fareCheckouts.paidAfterCloseCents,
      refundedCents: fareCheckouts.refundedCents,
      currency: fareCheckouts.currency,
      paidAt: fareCheckouts.paidAfterCloseAt,
    })
    .from(fareCheckouts)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, fareCheckouts.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(
      and(eq(fareCheckouts.shopId, shopId), isNotNull(fareCheckouts.paidAfterCloseAt), stillOwed),
    )
    .orderBy(
      asc(fareCheckouts.paidAfterCloseAt),
      asc(tripsWithDeleted.title),
      asc(fareCheckouts.id),
    )
    .limit(QUEUE_LIMIT);
  if (rows.length === 0) return [];

  const names = await db
    .select({
      checkoutId: checkoutBookingsOfEitherPurpose.checkoutId,
      fullName: peopleWithRemoved.fullName,
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        inArray(
          checkoutBookingsOfEitherPurpose.checkoutId,
          rows.map((row) => row.checkoutId),
        ),
      ),
    )
    .orderBy(asc(bookings.createdAt), asc(peopleWithRemoved.fullName), asc(bookings.id));
  const namesByCheckout = new Map<string, string[]>();
  for (const { checkoutId, fullName } of names) {
    namesByCheckout.set(checkoutId, [...(namesByCheckout.get(checkoutId) ?? []), fullName]);
  }

  return rows.map((row) => ({
    checkoutId: row.checkoutId,
    tripId: row.tripId,
    tripTitle: row.tripTitle,
    tripStartsAt: row.tripStartsAt,
    diverNames: namesByCheckout.get(row.checkoutId) ?? [],
    amountCents: (row.capturedCents ?? 0) - row.refundedCents,
    currency: row.currency,
    paidAt: row.paidAt ?? row.tripStartsAt,
  }));
}

/** `needs_reconciliation`: a reversal may exist unrecorded, and a human matches it first. */
export type PaidAfterCloseRefundOutcome =
  | { status: "refunded"; amountCents: number }
  | {
      status: "not_owed" | "in_progress" | "needs_reconciliation" | "not_connected" | "failed";
    };

/**
 * The intent is committed under the checkout's lock before the Stripe call; the books move only
 * after Stripe confirms. Touches no seat: none was marked paid from this session.
 */
export async function refundPaidAfterCloseCheckout(
  db: AppDb,
  {
    shopId,
    checkoutId,
    actorPersonId,
  }: {
    shopId: string;
    checkoutId: string;
    /** The staffer sending it back, named on the departure's activity log. */
    actorPersonId: string;
  },
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
  options: { staleBefore?: Date } = {},
): Promise<PaidAfterCloseRefundOutcome> {
  const staleBefore =
    options.staleBefore ?? new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS);
  const claim = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(fareCheckouts)
      .where(and(eq(fareCheckouts.id, checkoutId), eq(fareCheckouts.shopId, shopId)))
      .for("update");
    if (!row || row.paidAfterCloseCents === null) return { status: "not_owed" as const };
    const owedCents = row.paidAfterCloseCents - row.refundedCents;
    if (owedCents <= 0) return { status: "not_owed" as const };

    const refundsOfThisCheckout = and(
      eq(paymentOperationIntents.shopId, shopId),
      eq(paymentOperationIntents.checkoutId, row.id),
      eq(paymentOperationIntents.kind, "refund"),
      eq(paymentOperationIntents.status, "started"),
    );
    const [live] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(
        and(
          refundsOfThisCheckout,
          gte(paymentOperationIntents.startedAt, staleBefore),
          sql`${paymentOperationIntents.stripeObjectId} is null`,
        ),
      )
      .limit(1);
    if (live) return { status: "in_progress" as const };
    const [unrecorded] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(and(refundsOfThisCheckout, awaitingStripeReconciliation()))
      .limit(1);
    if (unrecorded) return { status: "needs_reconciliation" as const };

    const account = await getShopStripeAccount(tx, shopId);
    if (
      !account ||
      !canAcceptPayments(account) ||
      account.stripeAccountId !== row.stripeAccountId
    ) {
      return { status: "not_connected" as const };
    }
    const intent = await startPaymentOperation(tx, { shopId, kind: "refund", checkoutId: row.id });
    return { status: "claimed" as const, intent, row, owedCents };
  });
  if (claim.status !== "claimed") return { status: claim.status };
  const { intent, row, owedCents } = claim;

  const result = await checkout.refundCheckoutSession(
    row.stripeAccountId,
    row.stripeSessionId,
    idempotencyKeyFor(intent.id),
    owedCents,
  );
  if (result.status === "unanswered") {
    // The reversal may exist: left `started`, marked, for a human — never
    // `failed`, which would let the next press reverse the money again.
    await markPaymentOperationUnanswered(db, intent.id);
    log("checkout.paid_after_close_refund_unanswered", "warn", { shopId, checkoutId: row.id });
    return { status: "needs_reconciliation" };
  }
  if (result.status !== "refunded") {
    await resolvePaymentOperation(db, intent.id, { status: "failed", errorMessage: result.status });
    log("checkout.paid_after_close_refund_failed", "warn", {
      shopId,
      checkoutId: row.id,
      providerStatus: result.status,
    });
    return { status: result.status === "not_configured" ? "not_connected" : "failed" };
  }
  // Durable the moment Stripe confirms it, before the count below.
  if (result.refundId) await recordPaymentOperationStripeObject(db, intent.id, result.refundId);
  await db.transaction(async (tx) => {
    await tx
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: sql`${checkoutsOfEitherPurpose.refundedCents} + ${owedCents}` })
      .where(
        and(eq(checkoutsOfEitherPurpose.id, row.id), eq(checkoutsOfEitherPurpose.shopId, shopId)),
      );
    await recordCheckoutCollection(tx, shopId, row.id);
    await recordShopActivity(tx, {
      shopId,
      actorPersonId,
      write: { code: "paid_after_close_refunded", checkoutId: row.id },
    });
  });
  await resolvePaymentOperation(db, intent.id, { status: "succeeded" });
  log("checkout.paid_after_close_refunded", "info", { shopId, checkoutId: row.id });
  return { status: "refunded", amountCents: owedCents };
}
