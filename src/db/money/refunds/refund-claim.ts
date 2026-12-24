import { and, eq, gte, sql } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction } from "@/db/client";
import { countRefundToSeat } from "@/db/money/checkout-shares";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import {
  awaitingStripeReconciliation,
  notAHeldSettlement,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import { getBookingPayment } from "@/db/money/payments";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import type { BookingPayment, PaymentOperationIntent } from "@/db/schema";
import {
  bookings,
  checkoutsOfEitherPurpose,
  fareCheckouts,
  paymentOperationIntents,
} from "@/db/schema";
import {
  checkoutRefundKey,
  enqueueCheckoutIntegrationEvent,
} from "@/db/shop-setup/integration-events";
import type { ShopCurrency } from "@/lib/money/money";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { nowDate } from "@/lib/time/clock";
import type { SeatRefundSource } from "./seat-refund";

/** Everything the Stripe call needs, decided under the booking's own lock. */
type BookingRefundPlan = SeatRefundSource & { stripeAccountId: string; currency: ShopCurrency };

/**
 * What one refund path decided about a booking's money, inside the lock —
 * either a plan to send Stripe, or the outcome that path answers with instead.
 * Generic in the outcome because the two callers refuse for different reasons:
 * a diver cancelling can be `forfeit`, a shop cancelling never can.
 */
export type BookingRefundDecision<Outcome> =
  | { proceed: true; plan: BookingRefundPlan }
  | { proceed: false; outcome: Outcome };

type BookingRefundClaim<Outcome> =
  | { status: "claimed"; intent: PaymentOperationIntent; plan: BookingRefundPlan }
  | { status: "not_found" | "in_progress" | "needs_reconciliation" }
  | { status: "refused"; outcome: Outcome };

/**
 * Claim the sole in-flight refund of one *booking*, under that booking row's
 * own lock — the booking-level twin of `claimOrderRefund` (src/db/money/orders/refund.ts).
 *
 * Without the lock, two concurrent cancellations of one booking both pass the
 * balance read and present Stripe two different keys, and Stripe accepts both
 * whenever the charge still has capacity. On a **shared party checkout** it does:
 * one payment intent covers several seats, so one seat is refunded twice out of
 * another seat's money while that other seat still reads `paid`.
 *
 * **The lock is on `bookings`, not `booking_payments`**, for the reason
 * `withBookingPaymentLock` (src/db/money/payments.ts) already states: `SELECT …
 * FOR UPDATE` on a row that does not exist yet takes no lock at all in
 * Postgres, and a booking's payment row is exactly the sort that may be
 * absent. The `bookings` row always exists, and it is the row every other
 * writer of this seat's money already serializes on.
 *
 * The whole money decision — is anything captured, does the window still hold,
 * how much comes back — runs inside the lock, in `decide`, because that
 * decision is read off the balance the lock exists to protect. What stays
 * outside is the Stripe call itself: the transaction commits **before** the
 * network round trip, never around it, which keeps `startPaymentOperation`'s
 * durability contract intact (CR-005) — a crash mid-call still leaves a
 * committed intent for the stuck-payment read (`src/db/platform/unfinished.ts`) to surface.
 *
 * A claim is a guard for the duration of one Stripe round trip, never a
 * permanent lock: an intent still `started` past `PAYMENT_CLAIM_STALE_AFTER_MS` belonged to a
 * process that died and is ignored, exactly as `claimBookingsForCheckout` and
 * `claimOrderRefund` treat theirs. The one exception is a stale intent carrying
 * a `stripeObjectId` — that column is written the moment Stripe confirms a
 * refund exists, so it is durable evidence money already moved and only the
 * local write after it failed. Minting a fresh intent for it would mint a fresh
 * idempotency key (deliberately, PAY-C1) and Stripe would accept a second
 * reversal against the balance still on the charge, which on a party checkout
 * is somebody else's fare. It belongs on the stuck-payment-operations panel,
 * where a human reconciles it, and answers `needs_reconciliation` here. So does
 * a stale intent marked unanswered: the refund went out, no answer came back,
 * and Stripe may have made it (`UNANSWERED_BY_STRIPE`).
 *
 * **PGlite caveat**, the same one `claimOrderRefund` carries: the default test
 * database is single-connection, so `FOR UPDATE` never blocks there and the
 * PGlite suite would stay green with the lock deleted. What those tests pin is
 * the ordering and the refusal codes; the lock's *presence* is asserted under
 * real contention in `src/db/money/refunds.postgres.test.ts`.
 *
 * `staleBefore` is injectable for the same reason `claimOrderRefund`'s is:
 * `payment_operation_intents.started_at` is stamped by the *database's* clock,
 * which `DIVEDAY_CLOCK` does not freeze.
 */
export async function claimBookingRefund<Outcome>(
  db: AppDb,
  input: { shopId: string; bookingId: string; staleBefore?: Date },
  decide: (
    tx: AppTransaction,
    payment: BookingPayment | null,
  ) => Promise<BookingRefundDecision<Outcome>>,
): Promise<BookingRefundClaim<Outcome>> {
  const staleBefore =
    input.staleBefore ?? new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS);
  const refundIntentsForThisBooking = and(
    eq(paymentOperationIntents.shopId, input.shopId),
    eq(paymentOperationIntents.bookingId, input.bookingId),
    eq(paymentOperationIntents.kind, "refund"),
    eq(paymentOperationIntents.status, "started"),
  );
  return db.transaction(async (tx): Promise<BookingRefundClaim<Outcome>> => {
    await boundLockWaits(tx);
    const [booking] = await lockSeatRows(
      tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId))),
    );
    if (!booking) return { status: "not_found" };

    // Read under the lock, never before it: this balance is what the decision
    // below is made of, and a value read outside could describe money a
    // concurrent reversal has already taken.
    const payment = await getBookingPayment(tx, input.shopId, input.bookingId);
    const decision = await decide(tx, payment);
    if (!decision.proceed) return { status: "refused", outcome: decision.outcome };

    const [live] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(and(refundIntentsForThisBooking, gte(paymentOperationIntents.startedAt, staleBefore)))
      .limit(1);
    if (live) return { status: "in_progress" };

    const [settledByStripe] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(and(refundIntentsForThisBooking, awaitingStripeReconciliation()))
      .limit(1);
    if (settledByStripe) return { status: "needs_reconciliation" };

    // The same rule one level up: money Stripe reversed off this seat's
    // checkout that no seat has been matched to yet (a dashboard refund on a
    // party's charge, ADR 20261009-stripe-reversals-reach-diveday). It may be
    // this very seat's money, so reversing the seat again could pay it twice.
    // A human matches it from the stuck-operations queue first.
    if (await checkoutHasUnreconciledReversal(tx, input.shopId, decision.plan)) {
      return { status: "needs_reconciliation" };
    }

    const intent = await startPaymentOperation(tx, {
      shopId: input.shopId,
      kind: "refund",
      bookingId: input.bookingId,
    });
    return { status: "claimed", intent, plan: decision.plan };
  });
}

/**
 * Whether the checkout a seat was paid through carries a reversal Stripe made
 * that DiveDay has not matched to a seat: a `started` refund intent on the
 * checkout itself, which only {@link parkStripeReversal} writes. Keyed, like
 * {@link countCheckoutRefund}, on the session id the seat's payment names; a
 * seat paid any other way matches no checkout.
 */
async function checkoutHasUnreconciledReversal(
  tx: AppTransaction,
  shopId: string,
  plan: Pick<BookingRefundPlan, "providerRef" | "stripeAccountId">,
): Promise<boolean> {
  const [held] = await tx
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .innerJoin(
      fareCheckouts,
      and(
        eq(fareCheckouts.id, paymentOperationIntents.checkoutId),
        eq(fareCheckouts.shopId, paymentOperationIntents.shopId),
      ),
    )
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        eq(paymentOperationIntents.kind, "refund"),
        eq(paymentOperationIntents.status, "started"),
        awaitingStripeReconciliation(),
        notAHeldSettlement(),
        eq(fareCheckouts.stripeSessionId, plan.providerRef),
        eq(fareCheckouts.stripeAccountId, plan.stripeAccountId),
      ),
    )
    .limit(1);
  return held !== undefined;
}

export async function lockCheckout(tx: AppTransaction, shopId: string, checkoutId: string | null) {
  if (!checkoutId) return; // mutation-ok: a row lock, tested on real Postgres by "writes both seats of one charge"
  await tx
    .select({ id: checkoutsOfEitherPurpose.id })
    .from(checkoutsOfEitherPurpose)
    .where(
      and(eq(checkoutsOfEitherPurpose.shopId, shopId), eq(checkoutsOfEitherPurpose.id, checkoutId)),
    )
    .for("update");
}

/**
 * Add a reversal DiveDay itself just made to the checkout's running
 * `refunded_cents`, so that when the same refund comes back as a
 * `charge.refunded` webhook, Stripe's cumulative figure already matches and
 * nothing is counted twice (ADR 20261009-stripe-reversals-reach-diveday).
 *
 * Keyed on the captured object the reversal was taken against — the Checkout
 * session id a checkout-paid seat carries as its `providerRef`. Anything else
 * (an order-paid seat, a counter mark) matches no checkout and adds nothing.
 */
export async function countCheckoutRefund(
  tx: AppTransaction,
  plan: Pick<BookingRefundPlan, "providerRef" | "stripeAccountId" | "refundCents">,
  bookingId: string,
): Promise<void> {
  const [counted] = await tx
    .update(checkoutsOfEitherPurpose)
    .set({ refundedCents: sql`${checkoutsOfEitherPurpose.refundedCents} + ${plan.refundCents}` })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.stripeSessionId, plan.providerRef),
        eq(checkoutsOfEitherPurpose.stripeAccountId, plan.stripeAccountId),
        eq(checkoutsOfEitherPurpose.purpose, "fare"),
      ),
    )
    .returning({
      id: checkoutsOfEitherPurpose.id,
      shopId: checkoutsOfEitherPurpose.shopId,
      refundedCents: checkoutsOfEitherPurpose.refundedCents,
    });
  // The shop's books hear about the refund in the same transaction that
  // counts it, keyed on the running total, so the `charge.refunded` webhook
  // that reports this same refund later finds nothing new to send.
  if (counted) {
    await countRefundToSeat(
      tx,
      { shopId: counted.shopId, bookingId, checkoutId: counted.id },
      plan.refundCents,
    );
    await recordCheckoutCollection(tx, counted.shopId, counted.id);
    await enqueueCheckoutRefundEvent(tx, counted, plan.refundCents);
  }
}

/** One refund against a completed checkout, for QuickBooks and Zapier (H-20261014-checkouts-reach-the-books). */
export async function enqueueCheckoutRefundEvent(
  tx: AppTransaction,
  checkout: { id: string; shopId: string; refundedCents: number },
  refundCents: number,
): Promise<void> {
  if (refundCents <= 0) return;
  await enqueueCheckoutIntegrationEvent(tx, {
    shopId: checkout.shopId,
    checkoutId: checkout.id,
    eventType: "order.refunded",
    idempotencyKey: checkoutRefundKey(checkout.id, checkout.refundedCents),
    refundCents,
  });
}
