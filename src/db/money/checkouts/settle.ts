import { and, asc, eq } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { capturedTotalCents, seatAsks } from "@/db/money/checkout-shares";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import { setBookingPaymentIfNotFinal } from "@/db/money/payments";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { freshEachTurn, unshownOrder } from "@/db/platform/query-helpers";
import type { BookingCheckout } from "@/db/schema";
import {
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  fareCheckouts,
} from "@/db/schema";
import {
  checkoutPaidKey,
  enqueueCheckoutIntegrationEvent,
  enqueueTipIntegrationEvent,
} from "@/db/shop-setup/integration-events";
import type { ShopCurrency } from "@/lib/money/money";
import { type CheckoutProvider, sessionIsSettled } from "@/lib/money/payments/checkout";
import { allocateSettledTotal } from "@/lib/money/payments/settlement";
import { taxAddedCents } from "@/lib/money/tax";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { recordCheckoutStripeCustomer } from "./reads";

/**
 * Lock a checkout's seats in id order before the checkout row: expiring writers hold the seat and then retire
 * its checkout. Link rows never move, so reading them first names the same seats.
 */
async function lockCheckoutSeatsBySessionId(
  tx: AppTransaction,
  stripeSessionId: string,
): Promise<void> {
  const seats = await tx
    .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      checkoutsOfEitherPurpose,
      and(
        eq(checkoutsOfEitherPurpose.id, checkoutBookingsOfEitherPurpose.checkoutId),
        eq(checkoutsOfEitherPurpose.shopId, checkoutBookingsOfEitherPurpose.shopId),
      ),
    )
    .where(eq(checkoutsOfEitherPurpose.stripeSessionId, stripeSessionId));
  await lockSeatsInOrder(
    tx,
    seats.map((seat) => seat.bookingId),
  );
}

function logPaidDisqualified(
  checkout: Pick<BookingCheckout, "shopId" | "id" | "stripeSessionId">,
  localStatus: string,
): void {
  log("checkout.paid_disqualified", "error", {
    shopId: checkout.shopId,
    checkoutId: checkout.id,
    stripeSessionId: checkout.stripeSessionId,
    localStatus,
  });
}

/** Stripe's own figures for a completed session, as the webhook or a re-read reported them. */
type ReportedTotals = { settledTotalCents?: number | null; settledTaxCents?: number | null };

/** Money that arrived for a checkout already closed here: recorded as owed back, and no seat is paid by it. */
async function recordPaidAfterClose(
  tx: AppTransaction,
  checkout: BookingCheckout,
  { settledTotalCents, settledTaxCents }: ReportedTotals,
): Promise<void> {
  // Charged after close: listed for staff to refund (`listPaidAfterCloseCheckouts`); first report stands.
  if (checkout.paidAfterCloseAt === null || checkout.collectionNeedsReview) {
    const exactTotal =
      checkout.settledTotalCents ??
      (settledTotalCents !== undefined &&
      settledTotalCents !== null &&
      Number.isSafeInteger(settledTotalCents) &&
      settledTotalCents >= 0
        ? settledTotalCents
        : null);
    const exactTax =
      checkout.taxCents ??
      (settledTaxCents !== undefined &&
      settledTaxCents !== null &&
      Number.isSafeInteger(settledTaxCents) &&
      settledTaxCents >= 0 &&
      exactTotal !== null &&
      settledTaxCents <= exactTotal
        ? settledTaxCents
        : null);
    await tx
      .update(checkoutsOfEitherPurpose)
      .set({
        paidAfterCloseAt: checkout.paidAfterCloseAt ?? nowDate(),
        collectionNeedsReview: exactTotal === null || (checkout.taxEnabled && exactTax === null),
        settledTotalCents: exactTotal,
        taxCents: exactTax,
        paidAfterCloseCents: exactTotal ?? checkout.paidAfterCloseCents ?? checkout.totalCents,
      })
      .where(
        and(
          eq(checkoutsOfEitherPurpose.id, checkout.id),
          eq(checkoutsOfEitherPurpose.purpose, "fare"),
        ),
      );
  }
  await recordCheckoutCollection(tx, checkout.shopId, checkout.id);
  logPaidDisqualified(checkout, checkout.status);
}

/** What Stripe's figures come to for this checkout, before anything is written. */
function readSettlement(
  checkout: BookingCheckout,
  { settledTotalCents, settledTaxCents }: ReportedTotals,
) {
  let reportedOverCeiling = false;
  // Stripe's totals only when usable; a recorded figure is never overwritten.
  const reportedSettledCents =
    settledTotalCents !== undefined &&
    settledTotalCents !== null &&
    Number.isInteger(settledTotalCents) &&
    settledTotalCents >= 0
      ? settledTotalCents
      : null;
  const reportedTaxCents =
    checkout.taxEnabled &&
    settledTaxCents !== undefined &&
    settledTaxCents !== null &&
    Number.isInteger(settledTaxCents) &&
    settledTaxCents >= 0
      ? settledTaxCents
      : null;
  // Tax on top widens the ceiling by Stripe's reported tax; without that evidence the pre-tax ceiling holds.
  const taxCeiling = taxAddedCents(checkout, reportedTaxCents ?? checkout.taxCents);
  const settledCeiling = checkout.totalCents + taxCeiling;
  if (reportedTaxCents !== null && reportedTaxCents > (reportedSettledCents ?? settledCeiling)) {
    log("checkout.tax_over_total", "error", {
      shopId: checkout.shopId,
      checkoutId: checkout.id,
      stripeSessionId: checkout.stripeSessionId,
      reportedTaxCents,
      reportedSettledCents,
    });
  }
  const usableTaxCents =
    reportedTaxCents === null
      ? null
      : Math.min(reportedTaxCents, reportedSettledCents ?? checkout.totalCents);
  if (reportedSettledCents !== null && reportedSettledCents > settledCeiling) {
    reportedOverCeiling = true;
    log("checkout.settled_total_over_asked", "error", {
      shopId: checkout.shopId,
      checkoutId: checkout.id,
      stripeSessionId: checkout.stripeSessionId,
      reportedCents: reportedSettledCents,
      askedCents: checkout.totalCents,
      taxCents: taxCeiling,
    });
  }
  const usableSettledCents =
    reportedSettledCents === null ? null : Math.min(reportedSettledCents, settledCeiling);
  const settledCents = checkout.settledTotalCents ?? usableSettledCents;
  const taxCents = checkout.taxCents ?? usableTaxCents;
  const contradictoryTax =
    (reportedTaxCents !== null && reportedTaxCents > (settledCents ?? checkout.totalCents)) ||
    (settledCents !== null && taxCents !== null && taxCents > settledCents);

  // A held checkout stops the percent plan's close (`closePricingMonth`); a consistent re-read clears it (money-ai-03).
  const cleanRead =
    reportedSettledCents !== null &&
    !reportedOverCeiling &&
    (!checkout.taxEnabled || reportedTaxCents !== null) &&
    (reportedTaxCents ?? 0) <= reportedSettledCents;
  const clearsReview =
    checkout.status === "completed" &&
    checkout.collectionNeedsReview &&
    cleanRead &&
    (checkout.settledTotalCents === null || checkout.settledTotalCents === reportedSettledCents);
  return {
    reportedSettledCents,
    reportedTaxCents,
    reportedOverCeiling,
    settledCents,
    taxCents,
    contradictoryTax,
    clearsReview,
  };
}

/** A replay over an already completed checkout: fills in what the first completion never had, or clears a review. */
async function repairCompletedCheckout(
  tx: AppTransaction,
  checkout: BookingCheckout,
  settlement: ReturnType<typeof readSettlement>,
): Promise<BookingCheckout | null> {
  const { reportedSettledCents, reportedTaxCents, reportedOverCeiling } = settlement;
  const { settledCents, taxCents, contradictoryTax, clearsReview } = settlement;
  // A replay over an already-completed checkout still backfills a
  // settled total the original completion never had (an older webhook
  // payload, an internal repair run), so the repaired payment rows
  // are written from Stripe's figure rather than the asked one.
  const needsRepair =
    clearsReview ||
    (checkout.settledTotalCents === null && settledCents !== null) ||
    (checkout.taxCents === null && taxCents !== null) ||
    (contradictoryTax && !checkout.collectionNeedsReview);
  if (!needsRepair) return checkout;
  const [repaired] = await tx
    .update(checkoutsOfEitherPurpose)
    .set(
      clearsReview
        ? {
            settledTotalCents: reportedSettledCents,
            taxCents: checkout.taxEnabled ? reportedTaxCents : checkout.taxCents,
            collectionNeedsReview: false,
          }
        : {
            settledTotalCents: settledCents,
            taxCents,
            collectionNeedsReview:
              checkout.collectionNeedsReview || reportedOverCeiling || contradictoryTax,
          },
    )
    .where(
      and(
        eq(checkoutsOfEitherPurpose.id, checkout.id),
        eq(checkoutsOfEitherPurpose.purpose, "fare"),
      ),
    )
    .returning();
  return repaired ?? null;
}

/** The first completion, `pending -> completed`, or null when another writer closed the row. */
async function completePendingCheckout(
  tx: AppTransaction,
  checkout: BookingCheckout,
  settlement: ReturnType<typeof readSettlement>,
): Promise<BookingCheckout | null> {
  const { reportedOverCeiling, settledCents, taxCents, contradictoryTax } = settlement;
  const [completed] = await tx
    .update(checkoutsOfEitherPurpose)
    .set({
      status: "completed",
      completedAt: nowDate(),
      settledTotalCents: settledCents,
      collectionNeedsReview: reportedOverCeiling || contradictoryTax,
      taxCents,
    })
    // Belt to the lock's braces: only a still-pending row completes.
    .where(
      and(
        eq(checkoutsOfEitherPurpose.id, checkout.id),
        eq(checkoutsOfEitherPurpose.status, "pending"),
        eq(checkoutsOfEitherPurpose.purpose, "fare"),
      ),
    )
    .returning();
  return completed ?? null;
}

/** Split what was captured across the checkout's seats, and pay each through the payment gate. */
async function settleEverySeat(
  tx: AppTransaction,
  checkout: BookingCheckout,
  updated: BookingCheckout,
): Promise<void> {
  const linked = await linkedSeats(tx, checkout.id);

  const shares = seatAsks(checkout, linked);
  const allocation = allocateSettledTotal(shares, capturedTotalCents(updated));
  const taxAllocation = allocateSettledTotal(shares, updated.taxCents ?? 0); // mutation-ok: both sides of the fallback are 0, so ?? and || agree
  // `setBookingPaymentIfNotFinal` re-checks for a cancelled seat (ADR 20260821-the-diver-may-release-their-own-seat).
  for (const [bookingId, shareCents] of allocation) {
    await recordSeatTax(tx, checkout.id, bookingId, taxAllocation.get(bookingId) ?? 0); // mutation-ok: both allocations hold the same seats
    const amountCents = shareLeftAfterRefund(linked, bookingId, shareCents);
    const wholeShareWentBack = shareCents > 0 && amountCents === 0; // mutation-ok: > 1 differs only for a one-cent share, which no fare produces
    if (wholeShareWentBack) continue;
    await setBookingPaymentIfNotFinal(tx, {
      shopId: checkout.shopId,
      bookingId,
      // `deposit_paid` clears the readiness gate; the balance is collected later.
      status: checkout.isDeposit ? "deposit_paid" : "paid",
      amountCents,
      currency: checkout.currency,
      provider: "stripe",
      providerRef: checkout.stripeSessionId,
      // The money trail appends only on a change (ADR 20260803-booking-payment-events).
      operation: "checkout_settled",
      receiptSource: { checkoutId: checkout.id },
    });
  }
}

/**
 * Mark a checkout paid from Stripe's evidence and cascade every booking through the payment gate in one transaction.
 * Idempotent and self-healing: a completed checkout re-runs the cascade; refunded or waived seats never regress (CR-004).
 */
export async function markCheckoutPaidBySessionId(
  db: DbExecutor,
  {
    stripeSessionId,
    expectedAccountId,
    settledTotalCents,
    settledTaxCents,
    outcome,
  }: {
    stripeSessionId: string;
    expectedAccountId?: string;
    /** Stripe's `amount_total`, split across bookings; absent, bookings fall back to their asked amounts. */
    settledTotalCents?: number | null;
    /** Stripe's reported tax total for the completed session. */
    settledTaxCents?: number | null;
    /**
     * Out: `firstCompletion` when this call moved `pending -> completed` (once, under the lock), for the party receipt;
     * `reportedOverCeiling` when Stripe's total exceeded what was asked (clamped; no receipt).
     */
    outcome?: { firstCompletion: boolean; reportedOverCeiling?: boolean };
  },
): Promise<BookingCheckout | null> {
  let firstCompletion = false;
  let reportedOverCeiling = false;
  const result = await db.transaction(async (tx) => {
    firstCompletion = false;
    reportedOverCeiling = false;
    // Seats first, then the checkout, the order every expiring writer takes, or the two deadlock.
    await lockCheckoutSeatsBySessionId(tx, stripeSessionId);
    // Status read under the checkout's lock, so an expiry that committed first wins.
    const [checkout] = await tx
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.stripeSessionId, stripeSessionId))
      .limit(1)
      .for("update");
    if (!checkout) return null;
    // Defense-in-depth (security review finding): a Stripe session id is
    // already globally unique across every connected account, so this
    // should never actually disagree, but cross-check the webhook event's
    // own account against the row it matched rather than trusting the id
    // match alone. `expectedAccountId === undefined` opts out (tests, an
    // internal caller with no event to cross-check).
    if (expectedAccountId !== undefined && expectedAccountId !== checkout.stripeAccountId) {
      log("checkout.paid_account_mismatch", "error", {
        checkoutId: checkout.id,
        shopId: checkout.shopId,
        expectedAccountId,
        checkoutAccountId: checkout.stripeAccountId,
      });
      return null;
    }

    // A tip settles only itself (ADR 20260726-post-trip-tipping).
    if (checkout.purpose === "tip") {
      return settleTipCheckout(tx, checkout, settledTotalCents);
    }

    // Only `pending` or `completed`: an expired checkout (Stripe's session can still complete from an old tab) is
    // never resurrected, as `refreshCheckoutFromStripe` also enforces. `completed` falls through to repair a partial run.
    if (checkout.status !== "pending" && checkout.status !== "completed") {
      await recordPaidAfterClose(tx, checkout, { settledTotalCents, settledTaxCents });
      return null;
    }

    const settlement = readSettlement(checkout, { settledTotalCents, settledTaxCents });
    reportedOverCeiling = settlement.reportedOverCeiling;
    const updated =
      checkout.status === "completed"
        ? await repairCompletedCheckout(tx, checkout, settlement)
        : await completePendingCheckout(tx, checkout, settlement);
    if (!updated) {
      if (checkout.status === "pending") logPaidDisqualified(checkout, "no_longer_pending");
      return null;
    }
    await recordCheckoutCollection(tx, updated.shopId, updated.id);
    firstCompletion = checkout.status === "pending";

    await settleEverySeat(tx, checkout, updated);
    // One sale per checkout for the books (H-20261014-checkouts-reach-the-books), keyed so a replay sends nothing twice.
    await enqueueCheckoutIntegrationEvent(tx, {
      shopId: updated.shopId,
      checkoutId: updated.id,
      eventType: "order.paid",
      idempotencyKey: checkoutPaidKey(updated.id),
    });
    return updated;
  });
  if (outcome) {
    outcome.firstCompletion = result !== null && firstCompletion;
    outcome.reportedOverCeiling = reportedOverCeiling;
  }
  return result;
}

async function recordSeatTax(
  tx: AppTransaction,
  checkoutId: string,
  bookingId: string,
  taxCents: number,
): Promise<void> {
  await tx
    .update(checkoutBookingsOfEitherPurpose)
    .set({ taxCents })
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
      ),
    );
}

function linkedSeats(tx: AppTransaction, checkoutId: string) {
  return tx
    .select({
      bookingId: checkoutBookingsOfEitherPurpose.bookingId,
      tripCents: checkoutBookingsOfEitherPurpose.tripCents,
      gearCents: checkoutBookingsOfEitherPurpose.gearCents,
      passThroughCents: checkoutBookingsOfEitherPurpose.passThroughCents,
      refundedToSeatCents: checkoutBookingsOfEitherPurpose.refundedToSeatCents,
    })
    .from(checkoutBookingsOfEitherPurpose)
    .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId));
}

function shareLeftAfterRefund(
  linked: readonly { bookingId: string; refundedToSeatCents: number }[],
  bookingId: string,
  shareCents: number,
): number {
  const refundedCents = linked
    .filter((row) => row.bookingId === bookingId)
    .reduce((sum, row) => sum + row.refundedToSeatCents, 0);
  return Math.max(0, shareCents - refundedCents);
}

/**
 * Settle a tip under the checkout's lock; idempotent. An `expired` tip still settles (DiveDay never retires tips).
 * Never more than the chosen amount; booked as income in the same transaction (H-20261014-checkouts-reach-the-books).
 */
async function settleTipCheckout(
  tx: AppTransaction,
  checkout: BookingCheckout,
  settledTotalCents: number | null | undefined,
): Promise<BookingCheckout | null> {
  if (checkout.status === "completed") return checkout;
  const reported =
    typeof settledTotalCents === "number" &&
    Number.isInteger(settledTotalCents) &&
    settledTotalCents >= 0
      ? Math.min(settledTotalCents, checkout.totalCents)
      : checkout.totalCents;
  const [updated] = await tx
    .update(checkoutsOfEitherPurpose)
    .set({ status: "completed", completedAt: nowDate(), settledTotalCents: reported })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.id, checkout.id),
        eq(checkoutsOfEitherPurpose.purpose, "tip"),
      ),
    )
    .returning();
  if (!updated) return null;
  await enqueueTipIntegrationEvent(tx, { shopId: updated.shopId, tipId: updated.id });
  return updated;
}

/**
 * Stripe's `checkout.session.async_payment_failed` (PAY-L1): `pending -> expired` with `asyncPaymentFailedAt`
 * (ADR 20260803-async-payment-failed). `booking_payments` is untouched: no payment row was ever written. Matches only
 * a `pending` row of the expected account, so it can never demote a settled checkout.
 */
export async function markCheckoutPaymentFailedBySessionId(
  db: DbExecutor,
  stripeSessionId: string,
  expectedAccountId?: string,
): Promise<BookingCheckout | null> {
  const [updated] = await db
    .update(checkoutsOfEitherPurpose)
    .set({ status: "expired", asyncPaymentFailedAt: nowDate() })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.stripeSessionId, stripeSessionId),
        eq(checkoutsOfEitherPurpose.status, "pending"),
        // Defense-in-depth account cross-check (security review finding) —
        // see markCheckoutPaidBySessionId. A no-op condition when
        // expectedAccountId is undefined.
        expectedAccountId === undefined
          ? undefined
          : eq(checkoutsOfEitherPurpose.stripeAccountId, expectedAccountId),
      ),
    )
    .returning();
  return updated ?? null;
}

/** A Stripe-expired session can no longer be paid; pending → expired, payments untouched. */
export async function markCheckoutExpiredBySessionId(
  db: DbExecutor,
  stripeSessionId: string,
  expectedAccountId?: string,
): Promise<BookingCheckout | null> {
  const [updated] = await db
    .update(checkoutsOfEitherPurpose)
    .set({ status: "expired" })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.stripeSessionId, stripeSessionId),
        eq(checkoutsOfEitherPurpose.status, "pending"),
        // Defense-in-depth account cross-check (security review finding) —
        // see markCheckoutPaidBySessionId. A no-op condition when
        // expectedAccountId is undefined.
        expectedAccountId === undefined
          ? undefined
          : eq(checkoutsOfEitherPurpose.stripeAccountId, expectedAccountId),
      ),
    )
    .returning();
  return updated ?? null;
}

/** The webhook-less fallback: ask Stripe directly; the return URL proves nothing. */
export async function refreshCheckoutFromStripe(
  db: DbExecutor,
  shopId: string,
  checkoutId: string,
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select()
    .from(checkoutsOfEitherPurpose)
    .where(
      and(eq(checkoutsOfEitherPurpose.id, checkoutId), eq(checkoutsOfEitherPurpose.shopId, shopId)),
    )
    .limit(1);
  if (!row) return null;
  if (row.status !== "pending") return row;

  const result = await checkout.retrieveCheckoutSession(row.stripeAccountId, row.stripeSessionId);
  if (result.status !== "ok") return row;
  // Record the Stripe Customer id before the status branch: erasure's only record of it.
  if (result.session.stripeCustomerId) {
    await recordCheckoutStripeCustomer(db, {
      stripeSessionId: row.stripeSessionId,
      stripeCustomerId: result.session.stripeCustomerId,
    });
  }
  if (sessionIsSettled(result.session)) {
    // Pass Stripe's settled total through, as the webhook would (PAY-H1/H2).
    return markCheckoutPaidBySessionId(db, {
      stripeSessionId: row.stripeSessionId,
      settledTotalCents: result.session.amountTotalCents,
      settledTaxCents: result.session.taxAmountCents,
    });
  }
  if (result.session.stripeStatus === "expired") {
    return markCheckoutExpiredBySessionId(db, row.stripeSessionId);
  }
  return row;
}

/** Re-read Stripe for held fare checkouts before the monthly close (money-ai-03); returns how many stay held. */
export async function recheckCollectionReview(
  db: DbExecutor,
  shopId: string,
  currency: ShopCurrency,
  checkout: Pick<CheckoutProvider, "retrieveCheckoutSession">,
): Promise<number> {
  const held = await db
    .select({
      id: fareCheckouts.id,
      stripeAccountId: fareCheckouts.stripeAccountId,
      stripeSessionId: fareCheckouts.stripeSessionId,
    })
    .from(fareCheckouts)
    .where(
      and(
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.currency, currency),
        eq(fareCheckouts.collectionNeedsReview, true),
      ),
    )
    .orderBy(...unshownOrder(asc(fareCheckouts.createdAt), asc(fareCheckouts.id)))
    .limit(25);
  let stillHeld = 0;
  for (const row of held) {
    const result = await checkout.retrieveCheckoutSession(row.stripeAccountId, row.stripeSessionId);
    if (result.status === "ok" && sessionIsSettled(result.session)) {
      await markCheckoutPaidBySessionId(db, {
        stripeSessionId: row.stripeSessionId,
        expectedAccountId: row.stripeAccountId,
        settledTotalCents: result.session.amountTotalCents,
        settledTaxCents: result.session.taxAmountCents,
      });
      // Read back: a paid-after-close checkout's completion answers null either way.
      const [after] = await freshEachTurn(
        db
          .select({ held: fareCheckouts.collectionNeedsReview })
          .from(fareCheckouts)
          .where(eq(fareCheckouts.id, row.id)),
      );
      if (after && !after.held) continue;
    }
    stillHeld += 1;
  }
  return stillHeld;
}
