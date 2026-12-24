import { and, eq, gt, gte, inArray, or, sum } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppTransaction, DbExecutor } from "@/db/client";
import {
  capturedTotalCents,
  countRefundToSeat,
  shareNotReturnedToSeat,
} from "@/db/money/checkout-shares";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import { applyStripeRefundedTotalToOrder } from "@/db/money/orders";
import { giveBackEmptiedCheckout } from "@/db/money/parked-refunds";
import {
  awaitingStripeReconciliation,
  cancelledSeatHoldsWithMoney,
  drawDownCancelledSeatHold,
  notAHeldSettlement,
} from "@/db/money/payment-operations";
import { setSeatSource } from "@/db/money/payments";
import {
  providerOfMoneyHeld,
  seatHeldFromCheckout,
  stripeHeldAfterRefund,
} from "@/db/money/seat-checkouts";
import { findStripePaymentTarget } from "@/db/money/stripe-payment-targets";
import { recordTipRefund } from "@/db/money/tip-reversals";
import type { BookingCheckout, BookingPayment, Order } from "@/db/schema";
import {
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  fareCheckouts,
  paymentOperationIntents,
  stripeRefundFailures,
} from "@/db/schema";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { parkStripeReversal } from "./cancellation";
import { enqueueCheckoutRefundEvent } from "./refund-claim";

/**
 * What a refund made **outside DiveDay** did here — a code, never a sentence.
 *
 * - `order_refunded` / `checkout_refunded` — recorded; the order (and its
 *   `order.refunded` integration event) or the seat now say what Stripe says.
 * - `checkout_unattributed` — a partial refund recorded against a party checkout's running
 *   total, but no single seat on it can be named as the one refunded, so no
 *   seat's payment row was guessed at. Held as an unattributed amount on the
 *   Orders index until staff pick the seat (`src/features/money/unattributed-refunds.ts`); never
 * split across the seats on a rule.
 * - `already_recorded` — Stripe's figure is already in DiveDay's books: the
 *   refund was DiveDay's own, or this is an older event arriving late.
 * - `deferred` — not yet: DiveDay's own refund of this money is mid-flight,
 *   or the payment it reverses has not settled here yet. The webhook answers
 *   non-2xx so Stripe delivers it again once that has finished.
 * - `not_found` — a charge DiveDay never raised (the shop's own till), or one
 *   whose checkout DiveDay retired before it settled.
 */
export type ExternalRefundOutcome =
  | { status: "order_refunded"; order: Order }
  | { status: "checkout_refunded" | "checkout_unattributed" }
  /** A tip's refund, counted on the tip alone (`tip-reversals.ts`). */
  | { status: "tip_refunded" }
  | { status: "already_recorded" | "deferred" | "not_found" }
  /** Waited past {@link REVERSAL_PATIENCE_MS}; now on the stuck-operations queue. */
  | { status: "parked" };

/**
 * How long a reversal may keep being redelivered before a human is asked
 * instead. Stripe retries a failing webhook for about three days; two leaves a
 * margin, and an order or checkout still unsettled after two days is not going
 * to settle on its own.
 */
const REVERSAL_PATIENCE_MS = 48 * 60 * 60 * 1000;

export type ExternalRefundInput = {
  /** The event's own `account` — the connected account whose charge this is. */
  stripeAccountId: string;
  paymentIntentId: string;
  /** The charge's `amount_refunded`: everything reversed off it so far, cumulative. */
  amountRefundedCents: number;
  /** The charge's own id — what a human searches the Stripe dashboard for. */
  chargeId: string;
  /** The event's `created` time; past {@link REVERSAL_PATIENCE_MS}, a wait parks. */
  occurredAt: Date;
  /** Injectable for tests; defaults to now. */
  now?: Date;
  /** See {@link claimBookingRefund} — the abandoned-attempt horizon, for tests. */
  staleBefore?: Date;
};

/**
 * Whether DiveDay's own refund of this money is between "Stripe was asked" and
 * "the local books say so". A fresh `started` refund intent is exactly that
 * window: the Stripe reversal may already exist — and this very event may be
 * its echo — while the local write that counts it has not landed. Recording it
 * from here as well would count it twice, so the webhook waits.
 *
 * A *fresh* intent counts, the horizon every claim in this file uses. So does
 * a `started` intent of any age that carries a Stripe object id: Stripe
 * confirmed that refund and the local write after it never landed, so this
 * event may be its echo, and counting it here would count it a second time
 * when a human reconciles the stuck operation. So does one marked unanswered:
 * the request went out and may have been honoured. Only an old intent with
 * neither (the process died, and nothing says Stripe was ever reached) is
 * ignored.
 */
async function ownRefundInFlight(
  db: DbExecutor,
  shopId: string,
  scope: { orderId: string } | { bookingIds: string[] },
  staleBefore: Date,
): Promise<boolean> {
  if ("bookingIds" in scope && scope.bookingIds.length === 0) return false;
  const [live] = await db
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        eq(paymentOperationIntents.kind, "refund"),
        eq(paymentOperationIntents.status, "started"),
        or(gte(paymentOperationIntents.startedAt, staleBefore), awaitingStripeReconciliation()),
        notAHeldSettlement(),
        "orderId" in scope
          ? eq(paymentOperationIntents.orderId, scope.orderId)
          : inArray(paymentOperationIntents.bookingId, scope.bookingIds),
      ),
    )
    .limit(1);
  return live !== undefined;
}

/**
 * **Record a refund somebody made in the Stripe dashboard** (ADR
 * 20261009-stripe-reversals-reach-diveday), from a `charge.refunded` event.
 *
 * Reconciles to Stripe's *cumulative* `amount_refunded`, never to the event's
 * own refund: the delta is `amount_refunded − refunded_cents`, computed under
 * the row's lock and applied only upward. That one rule is what makes every
 * hostile sequence converge:
 *
 * - **DiveDay's own refund comes back as a webhook too.** Its local write has
 *   already raised `refunded_cents` (orders through `refundOrder`, checkouts
 *   through `countCheckoutRefund`), so the delta is zero. If the webhook beats
 *   that write, `ownRefundInFlight` defers it until the write has landed.
 * - **Redelivery, and two refunds' events in either order.** A replay or an
 *   older event carries a cumulative already reached, and is a no-op; the
 *   newest event carries everything.
 * - **A refund that outruns its own settlement.** An order still open, or a
 *   checkout still pending, cannot hold a refund yet; the event is deferred
 *   rather than dropped, since Stripe will not send it again otherwise.
 *
 * An order moves through the very `applyOrderUpdate` every DiveDay refund uses,
 * so its booking's payment row, Reports and the integrations' `order.refunded`
 * move with it. A checkout moves its own running total, and its seat's payment
 * row when exactly one captured seat is on it; a party checkout's partial refund
 * names no seat, so none is guessed at, and its whole refund takes every seat's share.
 *
 * Money is never moved from here — this only writes down what Stripe already
 * did. Tenant-safe by construction: the target is found by the event's own
 * account (`findStripePaymentTarget`).
 */
export async function recordStripeChargeRefund(
  db: DbExecutor,
  input: ExternalRefundInput,
  lookup?: PaymentSourceLookup,
): Promise<ExternalRefundOutcome> {
  const outcome = await applyStripeChargeRefund(db, input, lookup);
  if (outcome.status !== "deferred") return outcome;
  const now = input.now ?? nowDate();
  if (now.getTime() - input.occurredAt.getTime() < REVERSAL_PATIENCE_MS) return outcome;
  // Still waiting after two days: an order that never settled here, a checkout
  // whose completion never arrived, or DiveDay's own refund stuck between
  // Stripe and the books. Re-answering 503 would only run out Stripe's retries
  // and drop it. A human reconciles it instead.
  const target = await findStripePaymentTarget(
    db,
    { stripeAccountId: input.stripeAccountId, paymentIntentId: input.paymentIntentId },
    lookup,
  );
  // A tip has no seat to match, so it is never parked for a human.
  if (target.kind === "none" || target.kind === "tip") return { status: "not_found" };
  await parkStripeReversal(db, {
    shopId: target.kind === "order" ? target.order.shopId : target.checkout.shopId,
    target:
      target.kind === "order" ? { orderId: target.order.id } : { checkoutId: target.checkout.id },
    chargeId: input.chargeId,
    reason: "unrecorded_refund",
    amountRefundedCents: input.amountRefundedCents,
  });
  return { status: "parked" };
}

/**
 * A dashboard refund of money captured after its checkout closed: raise the
 * checkout's `refunded_cents` to Stripe's cumulative figure, capped at what
 * was captured, under the checkout's lock. DiveDay's own refund of it
 * (`refundPaidAfterCloseCheckout`) counts itself, so its echo adds nothing;
 * while that refund is between Stripe and the books, this waits.
 */
async function countPaidAfterCloseRefund(
  db: DbExecutor,
  checkoutId: string,
  input: ExternalRefundInput,
  staleBefore: Date,
): Promise<ExternalRefundOutcome> {
  return db.transaction(async (tx): Promise<ExternalRefundOutcome> => {
    const [current] = await tx
      .select()
      .from(fareCheckouts)
      .where(eq(fareCheckouts.id, checkoutId))
      .for("update");
    if (current?.paidAfterCloseCents === null || current === undefined) {
      return { status: "not_found" };
    }
    const [ownInFlight] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.shopId, current.shopId),
          eq(paymentOperationIntents.checkoutId, current.id),
          eq(paymentOperationIntents.kind, "refund"),
          eq(paymentOperationIntents.status, "started"),
          // Fresh, or confirmed or unanswered by Stripe and never counted:
          // `ownRefundInFlight`'s rule.
          or(gte(paymentOperationIntents.startedAt, staleBefore), awaitingStripeReconciliation()),
          notAHeldSettlement(),
        ),
      )
      .limit(1);
    if (ownInFlight) return { status: "deferred" };
    const reversedTotal = Math.min(
      await refundedTotalNetOfLaterFailures(tx, { checkoutId: current.id }, input),
      current.paidAfterCloseCents,
    );
    if (reversedTotal <= current.refundedCents) return { status: "already_recorded" };
    await tx
      .update(checkoutsOfEitherPurpose)
      .set({ refundedCents: reversedTotal })
      .where(
        and(
          eq(checkoutsOfEitherPurpose.id, current.id),
          eq(checkoutsOfEitherPurpose.purpose, "fare"),
        ),
      );
    await recordCheckoutCollection(tx, current.shopId, current.id);
    return { status: "checkout_refunded" };
  });
}

/**
 * **Stripe's running total, less refunds that failed after it**. A `charge.refunded` stamped no
 * later than a refund failure this
 * order or checkout has since recorded still counts the refund that failed:
 * delivered late, it would put the failed refund back on the books. Each
 * failure written after the event's own instant comes off the total, by the
 * amount the failure took back. The tip path keeps the same rule
 * (`recordTipRefund`, src/db/money/tip-reversals.ts).
 */
async function refundedTotalNetOfLaterFailures(
  db: DbExecutor,
  target: { checkoutId: string },
  input: Pick<ExternalRefundInput, "amountRefundedCents" | "occurredAt">,
): Promise<number> {
  const [failures] = await db
    .select({ failed: sum(stripeRefundFailures.amountCents) })
    .from(stripeRefundFailures)
    .where(
      and(
        eq(stripeRefundFailures.checkoutId, target.checkoutId),
        gt(stripeRefundFailures.failedAt, input.occurredAt),
      ),
    );
  return Math.max(0, input.amountRefundedCents - Number(failures?.failed ?? 0));
}

async function seatsHoldingMoneyFrom(
  tx: AppTransaction,
  checkout: BookingCheckout,
  coveredIds: string[],
): Promise<BookingPayment[]> {
  const holding: BookingPayment[] = [];
  for (const bookingId of coveredIds) {
    const held = await seatHeldFromCheckout(tx, checkout.shopId, bookingId, checkout);
    if (held && held.heldCents > 0) holding.push(held.seat);
  }
  return holding;
}

async function wholeRefundSettled(
  tx: AppTransaction,
  checkout: BookingCheckout,
  reversedTotal: number,
  holding: BookingPayment[],
  cancelledSeatHolds: { id: string; amountCents: number }[],
): Promise<boolean> {
  const asked = checkout.settledTotalCents ?? checkout.totalCents; // mutation-ok: ?? and || agree, since no paid checkout settles at 0
  if (reversedTotal < Math.min(asked, capturedTotalCents(checkout))) return false; // mutation-ok: a paid checkout states its settled total, so both sides agree, and false reads like undefined
  return giveBackEmptiedCheckout(tx, checkout.shopId, checkout, holding, cancelledSeatHolds);
}

/** Put a dashboard refund of an invoice on the order it paid, unless DiveDay's own refund of it is still running. */
async function refundOrderCharge(
  db: DbExecutor,
  order: Order,
  input: ExternalRefundInput,
  staleBefore: Date,
): Promise<ExternalRefundOutcome> {
  if (await ownRefundInFlight(db, order.shopId, { orderId: order.id }, staleBefore)) {
    return { status: "deferred" };
  }
  // Failures since the event's instant come off under the order's lock.
  const outcome = await applyStripeRefundedTotalToOrder(
    db,
    order,
    input.amountRefundedCents,
    input.occurredAt,
  );
  if (outcome.status === "refunded") return { status: "order_refunded", order: outcome.order };
  if (outcome.status === "not_settled") return { status: "deferred" };
  if (outcome.status === "not_paid") return { status: "not_found" };
  return { status: "already_recorded" };
}

/** Count the refund on the checkout, without saying whose seat it was. */
async function countRefundOnCheckout(
  tx: AppTransaction,
  current: BookingCheckout,
  delta: number,
): Promise<void> {
  await tx
    .update(checkoutsOfEitherPurpose)
    .set({ refundedCents: current.refundedCents + delta })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.id, current.id),
        eq(checkoutsOfEitherPurpose.purpose, "fare"),
      ),
    );
  await recordCheckoutCollection(tx, current.shopId, current.id);
  await enqueueCheckoutRefundEvent(
    tx,
    { id: current.id, shopId: current.shopId, refundedCents: current.refundedCents + delta },
    delta,
  );
}

/** Take the refund off the one seat that still holds this checkout's money. */
async function takeRefundOffOnlySeat(
  tx: AppTransaction,
  current: BookingCheckout,
  onlySeat: BookingPayment,
  delta: number,
): Promise<void> {
  const manualHeldCents = onlySeat.provider === "mixed" ? onlySeat.manualHeldCents : 0; // mutation-ok: a seat this refund reaches holds Stripe money, so only a mixed one carries hand money
  const stripeRemaining = await stripeHeldAfterRefund(
    tx,
    current.shopId,
    { ...onlySeat, manualHeldCents },
    current.id,
    delta,
  );
  const { shopId, bookingId } = onlySeat;
  const paidSeat = { shopId, bookingId, checkoutId: current.id };
  const shareCents = await shareNotReturnedToSeat(tx, paidSeat);
  const remaining = stripeRemaining + manualHeldCents;
  await setSeatSource(tx, {
    source: { from: { checkoutId: current.id }, gaveBack: delta },
    shopId: current.shopId,
    bookingId: onlySeat.bookingId,
    // The same shape an order refund writes: a partial leaves what the shop
    // still holds and stays `partly_refunded`, which still clears boarding.
    status: remaining > 0 ? "partly_refunded" : "refunded",
    amountCents: remaining,
    currency: onlySeat.currency,
    manualHeldCents,
    method: manualHeldCents ? onlySeat.method : null, // mutation-ok: a seat with no hand money records no method, so both arms agree there
    provider: providerOfMoneyHeld(onlySeat, manualHeldCents),
    providerRef: onlySeat.providerRef,
    operation: "stripe_dashboard_refund",
  });
  await countRefundToSeat(tx, paidSeat, Math.min(delta, shareCents));
  await recordCheckoutCollection(tx, current.shopId, current.id);
}

/** A refund no single seat answers for: drawn from the cancelled seats that held it, or parked for staff to match. */
async function leaveRefundUnattributed(
  tx: AppTransaction,
  current: BookingCheckout,
  input: ExternalRefundInput,
  refund: {
    delta: number;
    holding: BookingPayment[];
    cancelledSeatHolds: Awaited<ReturnType<typeof cancelledSeatHoldsWithMoney>>;
  },
): Promise<ExternalRefundOutcome> {
  const { delta, holding, cancelledSeatHolds } = refund;
  const heldOnCancelledSeats = cancelledSeatHolds.reduce(
    (total, hold) => total + hold.amountCents,
    0,
  );
  if (holding.length === 0 && delta >= heldOnCancelledSeats) {
    for (const hold of cancelledSeatHolds)
      await drawDownCancelledSeatHold(tx, current.shopId, hold, hold.amountCents);
    // No seat of this checkout holds money from it any more: every seat was
    // already refunded or released. There is nothing for staff to match it
    // to, so it is counted on the checkout and not parked; a parked row
    // here would sit on the Orders queue with no seat to offer for ever.
    log("stripe_refund.checkout_nothing_held", "warn", {
      shopId: current.shopId,
      checkoutId: current.id,
    });
    return { status: "checkout_unattributed" };
  }
  // Counted on the checkout, matched to no seat — and parked, so that a
  // human matches it and no seat of this charge is reversed on top of it
  // meanwhile ({@link checkoutHasUnreconciledReversal}). Inside this
  // transaction, so the count and the hold land together.
  await parkStripeReversal(tx, {
    shopId: current.shopId,
    target: { checkoutId: current.id },
    chargeId: input.chargeId,
    reason: "unattributed_refund",
    amountRefundedCents: input.amountRefundedCents,
    unattributedCents: delta,
  });
  log("stripe_refund.checkout_unattributed", "warn", {
    shopId: current.shopId,
    checkoutId: current.id,
    seatsHolding: holding.length,
    cancelledSeatHolds: cancelledSeatHolds.length,
  });
  return { status: "checkout_unattributed" };
}

/** Put a dashboard refund of a fare checkout on its seats, under the seats' and then the checkout's locks. */
async function refundCheckoutCharge(
  db: DbExecutor,
  checkout: BookingCheckout,
  input: ExternalRefundInput,
  staleBefore: Date,
): Promise<ExternalRefundOutcome> {
  const covered = await db
    .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, checkout.shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id),
      ),
    );
  const coveredIds = covered.map((row) => row.bookingId);
  if (await ownRefundInFlight(db, checkout.shopId, { bookingIds: coveredIds }, staleBefore)) {
    return { status: "deferred" };
  }

  return db.transaction(async (tx): Promise<ExternalRefundOutcome> => {
    // The seats, then the checkout: the one order for this pair
    // (`lockSeatsInOrder`). DiveDay's own refund writes a seat and then counts
    // the money here; taking the checkout first deadlocked against it.
    await lockSeatsInOrder(tx, coveredIds);
    const [current] = await tx
      .select()
      .from(fareCheckouts)
      .where(eq(fareCheckouts.id, checkout.id))
      .for("update");
    if (!current) return { status: "not_found" };
    const captured = current.settledTotalCents ?? current.totalCents;
    const reversedTotal = Math.min(
      await refundedTotalNetOfLaterFailures(tx, { checkoutId: current.id }, input),
      captured,
    );
    const delta = reversedTotal - current.refundedCents;
    if (delta <= 0) return { status: "already_recorded" };

    await countRefundOnCheckout(tx, current, delta);

    // The seats this session still holds money for, read under the seats' and the checkout's locks.
    const holding = await seatsHoldingMoneyFrom(tx, current, coveredIds);
    const cancelledSeatHolds = await cancelledSeatHoldsWithMoney(tx, current.shopId, current.id);
    const [onlySeat, ...others] = holding;
    const [onlyHold, ...otherHolds] = cancelledSeatHolds;
    if (await wholeRefundSettled(tx, current, reversedTotal, holding, cancelledSeatHolds))
      return { status: "checkout_refunded" };
    const holdIsTheOnlyAnswer = onlyHold?.status === "started" || !onlySeat;
    if (
      onlyHold &&
      otherHolds.length === 0 &&
      holdIsTheOnlyAnswer &&
      delta <= onlyHold.amountCents
    ) {
      await drawDownCancelledSeatHold(tx, current.shopId, onlyHold, delta);
      return { status: "checkout_refunded" };
    }
    if (!onlySeat || others.length > 0 || cancelledSeatHolds.length > 0) {
      return leaveRefundUnattributed(tx, current, input, { delta, holding, cancelledSeatHolds });
    }
    await takeRefundOffOnlySeat(tx, current, onlySeat, delta);
    return { status: "checkout_refunded" };
  });
}

async function applyStripeChargeRefund(
  db: DbExecutor,
  input: ExternalRefundInput,
  lookup?: PaymentSourceLookup,
): Promise<ExternalRefundOutcome> {
  const staleBefore =
    input.staleBefore ?? new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS);
  const target = await findStripePaymentTarget(
    db,
    { stripeAccountId: input.stripeAccountId, paymentIntentId: input.paymentIntentId },
    lookup,
  );
  if (target.kind === "none") return { status: "not_found" };
  if (target.kind === "tip") {
    return recordTipRefund(db, target.checkout, input.amountRefundedCents, input.occurredAt);
  }

  if (target.kind === "order") return refundOrderCharge(db, target.order, input, staleBefore);

  const { checkout } = target;
  // A completion not handled yet: the refund has nothing to land on.
  if (checkout.status === "pending") return { status: "deferred" };
  // Retired here before it settled, then paid at Stripe anyway: the money
  // waits on the Orders index as owed back, and a refund
  // made in the dashboard is what pays it. Counted on the checkout only; no
  // seat was ever marked paid from this session.
  if (checkout.status === "expired" && checkout.paidAfterCloseCents !== null) {
    return countPaidAfterCloseRefund(db, checkout.id, input, staleBefore);
  }
  // Retired here before it settled (a stale quote, a reschedule) — DiveDay
  // never counted this money in, so there is nothing to count back out.
  if (checkout.status !== "completed") return { status: "not_found" };

  return refundCheckoutCharge(db, checkout, input, staleBefore);
}
