import { and, eq, gte, sql } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import {
  awaitingStripeReconciliation,
  idempotencyKeyFor,
  markPaymentOperationUnanswered,
  notAHeldSettlement,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { releaseTripCreditForBooking } from "@/db/money/trip-credit-release";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import type { BookingPayment, PaymentOperationIntent } from "@/db/schema";
import {
  bookings,
  checkoutsOfEitherPurpose,
  fareCheckouts,
  includingDeleted,
  paymentOperationIntents,
  tripsWithDeleted,
} from "@/db/schema";
import {
  checkoutRefundKey,
  enqueueCheckoutIntegrationEvent,
} from "@/db/shop-setup/integration-events";
import { cancellationWindowOutcome, refundOnCancellation } from "@/lib/money/deposits";
import type { ShopCurrency } from "@/lib/money/money";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/**
 * The result of attempting an automated refund when a paid seat is cancelled.
 * Only `refunded` moved money; every other outcome leaves the payment row
 * untouched so a "refunded" status never outruns an actual Stripe reversal.
 */
export type CancellationRefundOutcome =
  | { status: "credit_returned" }
  | { status: "refunded"; amountCents: number }
  /** Inside no window, or past a stated deadline — the seat is non-refundable. */
  | { status: "forfeit" }
  /** The trip states no cancellation window, so automation stays out of it. */
  | { status: "no_policy" }
  /** Nothing was captured (unpaid, waived, or already refunded). */
  | { status: "unpaid" }
  /** Refund is owed but can't be automated here — staff must issue it. */
  /**
   * Refund is owed, or may be, but can't be automated here — staff must issue
   * it. `turned_away`: the desk turned this diver away before the seat was
   * removed (H-20261015-who-may-turn-someone), so the diver's cancellation window does not apply and
   * whether the fare is moved, refunded or kept is a person's call.
   */
  | {
      status: "manual";
      reason: "not_stripe" | "not_connected" | "not_refundable" | "turned_away";
    }
  /**
   * Another refund of this same seat is already at Stripe. Refused *locally*
   * rather than sent as a second reversal — see {@link claimBookingRefund}.
   */
  | { status: "in_progress" }
  /**
   * A previous attempt got a refund out of Stripe and then failed to record it.
   * A human reconciles that against the Stripe dashboard; this never reverses
   * more money on top of it — see {@link claimBookingRefund}.
   */
  | { status: "needs_reconciliation" }
  /** Stripe was asked to refund and failed; staff should retry. */
  | { status: "failed" };

export type RefundOnCancellationInput = {
  shopId: string;
  bookingId: string;
  /** Injectable for tests; defaults to now. */
  now?: Date;
  /** See {@link claimBookingRefund} — the abandoned-attempt horizon, for tests. */
  staleBefore?: Date;
};

/** Everything the Stripe call needs, decided under the booking's own lock. */
type BookingRefundPlan = {
  refundCents: number;
  stripeAccountId: string;
  /** The captured Stripe object this reversal is taken against. */
  providerRef: string;
  currency: ShopCurrency;
};

/**
 * What one refund path decided about a booking's money, inside the lock —
 * either a plan to send Stripe, or the outcome that path answers with instead.
 * Generic in the outcome because the two callers refuse for different reasons:
 * a diver cancelling can be `forfeit`, a shop cancelling never can.
 */
type BookingRefundDecision<Outcome> =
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
 * Before this, both cancellation paths read the seat's retained balance with a
 * plain `getBookingPayment`, minted an intent — and therefore a fresh
 * `Idempotency-Key` — and called Stripe, with no lock held across the three.
 * Two concurrent cancellations of one booking both passed the balance read,
 * presented Stripe two different keys, and Stripe accepted both whenever the
 * underlying charge still had capacity. On a **shared party checkout** it does:
 * one payment intent covers several seats, so a per-seat reversal never
 * exhausts it, and one seat is refunded twice out of another seat's money while
 * that other seat still reads `paid`. The race is older than the
 * partial-refund work — `git show 000b2bcc^:src/db/money/refunds.ts` has the same
 * shape — so it applied to a plain `paid` seat exactly as it does now.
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

/**
 * **Hand a Stripe reversal to a human**, on the queue every stuck Stripe call
 * already uses (the stuck-payment read (`src/db/platform/unfinished.ts`): the Orders index and Today).
 *
 * Written as a `started` refund intent against the order or checkout, carrying
 * the charge id as its Stripe object so the shop can find it in the dashboard.
 * That is the very shape of a refund DiveDay sent and never recorded, and it is
 * refused the same way: no automatic refund of that money runs while it is
 * there (`claimOrderRefund`, {@link checkoutHasUnreconciledReversal}).
 *
 * One row per (target, charge, cumulative figure): a redelivery of the same
 * event finds the row it wrote and adds nothing.
 */
export async function parkStripeReversal(
  db: DbExecutor,
  input: {
    shopId: string;
    target: { orderId: string } | { checkoutId: string };
    chargeId: string;
    reason: "unattributed_refund" | "unrecorded_refund";
    amountRefundedCents: number;
    /**
     * An unattributed refund's own share of that figure — what this event took
     * that no seat carries — which staff match to seats from the Orders index
     * (`src/features/money/unattributed-refunds.ts`).
     */
    unattributedCents?: number;
  },
): Promise<void> {
  const note = `${input.reason}:${input.amountRefundedCents}`;
  const targetMatch =
    "orderId" in input.target
      ? eq(paymentOperationIntents.orderId, input.target.orderId)
      : eq(paymentOperationIntents.checkoutId, input.target.checkoutId);
  const [already] = await db
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, input.shopId),
        eq(paymentOperationIntents.kind, "refund"),
        eq(paymentOperationIntents.status, "started"),
        eq(paymentOperationIntents.stripeObjectId, input.chargeId),
        eq(paymentOperationIntents.errorMessage, note),
        targetMatch,
      ),
    )
    .limit(1);
  if (already) return;
  await db.insert(paymentOperationIntents).values({
    shopId: input.shopId,
    kind: "refund",
    ...input.target,
    stripeObjectId: input.chargeId,
    errorMessage: note,
    amountCents: input.unattributedCents ?? null,
  });
  log("stripe_refund.parked", "warn", {
    shopId: input.shopId,
    reason: input.reason,
    ...input.target,
  });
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

/**
 * Automatically refund a cancelled booking when the shop's stated cancellation
 * window still holds, moving money only through the shop's own connected
 * Stripe account. Deliberately conservative and fail-safe:
 *
 * - Automation is gated on a *stated* window (`no_policy` otherwise) so a shop
 *   that never opted in keeps today's fully staff-run refunds.
 * - Only a Stripe-captured payment can be reversed here; a counter/cash mark
 *   (`provider !== "stripe"`) returns `manual` for staff to handle.
 * - The payment row flips to `refunded` *only* after Stripe confirms the
 *   reversal. A `not_configured`/`failed` provider leaves it paid, so the
 *   feature degrades to the declarative-window bridge it replaces.
 *
 * Tenant-safe: the booking must belong to the shop. Callable outside a route
 * (docs H-20260724-payment-deposit-cancellation-refund automated-refund slice).
 */
export async function refundBookingOnCancellation(
  db: AppDb,
  input: RefundOnCancellationInput,
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<CancellationRefundOutcome> {
  const now = input.now ?? nowDate();

  const [row] = await db
    .select({ trip: tripsWithDeleted, turnedAwayAt: bookings.turnedAwayAt })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!row) return { status: "failed" };

  // The decision and the intent (its Idempotency-Key) are made inside the booking's lock, so a
  // second concurrent cancel is refused locally; a distinct refund still gets a key of its own.
  const claim = await claimBookingRefund<CancellationRefundOutcome>(
    db,
    { shopId: input.shopId, bookingId: input.bookingId, staleBefore: input.staleBefore },
    async (tx, payment) => {
      const credit = await releaseTripCreditForBooking(tx, input.shopId, input.bookingId);
      if (
        credit.currentCreditReturned &&
        (payment?.provider === "trip_credit" || !isCapturedPaymentStatus(payment?.status))
      ) {
        return { proceed: false, outcome: { status: "credit_returned" } };
      }
      if (!isCapturedPaymentStatus(payment?.status)) {
        return { proceed: false, outcome: { status: "unpaid" } };
      }
      // **Turned away, then removed** (layer 3 review, dde-2 #2): the diver
      // did not cancel, so their cancellation window is not the rule. A
      // "past the window, non-refundable" here would be a forfeit nobody
      // decided. Nothing moves automatically; the order is where a person
      // moves, refunds or keeps it.
      if (row.turnedAwayAt) {
        return { proceed: false, outcome: { status: "manual", reason: "turned_away" } };
      }

      const window = cancellationWindowOutcome(row.trip, now);
      if (window === "no_policy") return { proceed: false, outcome: { status: "no_policy" } };
      if (window === "forfeit") return { proceed: false, outcome: { status: "forfeit" } };

      // A refund is owed. Only a Stripe-captured payment can be auto-reversed
      // here; a counter/cash mark (provider not "stripe", commonly with no
      // recorded amount) is owed a refund too but staff must issue it — never
      // silently drop it as "unpaid" just because the amount wasn't recorded.
      const decision =
        payment.amountCents === null
          ? null
          : refundOnCancellation(row.trip, payment.amountCents, now);
      if (payment.provider !== "stripe" || !payment.providerRef || !decision) {
        return { proceed: false, outcome: { status: "manual", reason: "not_stripe" } };
      }
      if (decision.refundCents <= 0) {
        return { proceed: false, outcome: { status: "manual", reason: "not_refundable" } };
      }

      const account = await getShopStripeAccount(tx, input.shopId);
      if (!account || !canAcceptPayments(account)) {
        return { proceed: false, outcome: { status: "manual", reason: "not_connected" } };
      }
      return {
        proceed: true,
        plan: {
          refundCents: decision.refundCents,
          stripeAccountId: account.stripeAccountId,
          providerRef: payment.providerRef,
          currency: payment.currency,
        },
      };
    },
  );
  if (claim.status === "refused") return claim.outcome;
  // The booking was read above, so a disappearance between the two is a fault
  // rather than a policy answer.
  if (claim.status === "not_found") return { status: "failed" };
  if (claim.status !== "claimed") return { status: claim.status };
  const { intent, plan } = claim;

  const result = await checkout.refundCheckoutSession(
    plan.stripeAccountId,
    plan.providerRef,
    idempotencyKeyFor(intent.id),
    plan.refundCents,
  );
  if (result.status === "refunded") {
    // Durable the moment Stripe confirms the refund exists — before the
    // local payment-row update below that could still fail (CR-005).
    if (result.refundId) await recordPaymentOperationStripeObject(db, intent.id, result.refundId);
    await db.transaction(async (tx) => {
      await setBookingPayment(tx, {
        shopId: input.shopId,
        bookingId: input.bookingId,
        status: "refunded",
        amountCents: 0,
        currency: plan.currency,
        provider: "stripe",
        providerRef: result.refundId ?? plan.providerRef,
        note: "Auto-refunded on cancellation within the free window",
        // An entry of its own: the capture this reverses stays in the
        // booking's entries (ADR 20260803-booking-payment-events).
        operation: "cancellation_refund",
      });
      // After the seat, never before it: the seat-then-checkout order.
      await countCheckoutRefund(tx, plan);
    });
    await resolvePaymentOperation(db, intent.id, { status: "succeeded" });
    return { status: "refunded", amountCents: plan.refundCents };
  }
  // Resolved `failed` only when Stripe answered *and* said no. A call that got
  // no answer stays `started`, marked unanswered, because the reversal may
  // exist: `claimBookingRefund` refuses on it and the stuck-payment read (`src/db/platform/unfinished.ts`)
  // shows it to a human. A reversal Stripe confirmed has its id recorded above,
  // and a crash before this line leaves the intent for the same two.
  if (result.status === "unanswered") {
    await markPaymentOperationUnanswered(db, intent.id);
    return { status: "needs_reconciliation" };
  }
  await resolvePaymentOperation(db, intent.id, { status: "failed", errorMessage: result.status });
  if (result.status === "not_refundable") return { status: "manual", reason: "not_refundable" };
  if (result.status === "not_configured") return { status: "manual", reason: "not_connected" };
  return { status: "failed" };
}
