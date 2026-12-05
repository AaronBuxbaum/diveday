import { and, eq } from "drizzle-orm";
import { releasePackageCoverageForBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  idempotencyKeyFor,
  markPaymentOperationUnanswered,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
} from "@/db/money/payment-operations";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { releaseTripCreditForBooking } from "@/db/money/trip-credit-release";
import { bookingPaymentEvents, bookings } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { claimBookingRefund, countCheckoutRefund } from "./cancellation";

/**
 * What happened to one seat's money when the *shop* cancelled the departure.
 *
 * There is no `forfeit` and no `no_policy` here, and that absence is the whole
 * decision: a cancellation window is a rule about a diver changing their mind,
 * and it has no bearing on a trip the shop took away
 * (ADR 20260813-shop-cancellation-refunds-itself).
 */
export type ShopCancellationRefundOutcome =
  | { status: "credit_returned" }
  | { status: "refunded"; amountCents: number }
  /** Package tanks were returned; no cash refund is owed. */
  | { status: "dive_returned" }
  /**
   * This seat's capture was already reversed — by an earlier pass of the same
   * cascade or sweep, or by staff. Distinct from `unpaid` because the diver's
   * message depends on it: a resumed cascade that read this as "nothing was
   * captured" would tell someone who paid and was refunded that they were never
   * charged.
   */
  | { status: "already_refunded" }
  /** Nothing was captured (unpaid or waived). */
  | { status: "unpaid" }
  /** Money is owed but no card can be reversed from here — staff must return it. */
  | { status: "manual"; reason: "not_stripe" | "not_connected" | "not_refundable" }
  /**
   * Another refund of this same seat is already at Stripe — a resumed cascade
   * racing the sweep, say. Refused *locally* rather than sent as a second
   * reversal (see {@link claimBookingRefund}). Distinct from
   * `already_refunded`, which is a reversal that has already landed.
   */
  | { status: "in_progress" }
  /**
   * A previous attempt got a refund out of Stripe and then failed to record it.
   * A human reconciles that against the Stripe dashboard; this never reverses
   * more money on top of it — see {@link claimBookingRefund}.
   */
  | { status: "needs_reconciliation" }
  /** Stripe was asked to refund and failed; staff should retry. */
  | { status: "failed" }
  /**
   * The caller who cancelled may not move money (H-20261013-call-off-queues-refunds), so the capture stays
   * where it is and a refund holder releases it
   * ({@link refundBookingsForShopCancelledTrip}). The diver is told it is owed.
   */
  | { status: "queued" };

/**
 * Refund a booking because the shop cancelled its departure — a weather
 * blow-out or the minimum-head-count sweep.
 *
 * The same Stripe path and the same connected-account rule as
 * `refundBookingOnCancellation`, with the window/forfeit arithmetic removed
 * rather than reused. The diver did nothing; the full capture goes back.
 *
 * **Idempotent through the payment row.** A refunded booking reads back as
 * `unpaid` here, so a resumed blow-out cascade or a re-run sweep never issues a
 * second reversal — which matters, because both callers are retry loops.
 *
 * Degrades exactly like its sibling: a counter/cash mark or a disconnected
 * account returns `manual` and lands on the staff queue, because there is no
 * card to reverse. What must never happen is silence — every caller states the
 * outcome in the mail the diver gets.
 *
 * Tenant-safe: the booking must belong to the shop.
 */
export async function refundBookingOnShopCancellation(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    staleBefore?: Date;
    /** Staff returning money a diver's own cancel left owed, not the shop calling it off. */
    owedAfterCancel?: boolean;
  },
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<ShopCancellationRefundOutcome> {
  // The shop-scoped lock finds no foreign booking, so a foreign caller moves no money.
  const claim = await claimBookingRefund<ShopCancellationRefundOutcome>(
    db,
    input,
    async (tx, payment) => {
      const credit = await releaseTripCreditForBooking(tx, input.shopId, input.bookingId);
      const released = await releasePackageCoverageForBooking(tx, input.shopId, input.bookingId);
      if (
        credit.currentCreditReturned &&
        (payment?.provider === "trip_credit" || !isCapturedPaymentStatus(payment?.status))
      ) {
        return { proceed: false, outcome: { status: "credit_returned" } };
      }
      if (released.length > 0 && payment?.provider === "dive_package") {
        return { proceed: false, outcome: { status: "dive_returned" } };
      }
      if (payment?.status === "refunded") {
        return { proceed: false, outcome: { status: "already_refunded" } };
      }
      if (!isCapturedPaymentStatus(payment?.status)) {
        const [packageConsumption] = await tx
          .select({ id: bookingPaymentEvents.id })
          .from(bookingPaymentEvents)
          .where(
            and(
              eq(bookingPaymentEvents.shopId, input.shopId),
              eq(bookingPaymentEvents.bookingId, input.bookingId),
              eq(bookingPaymentEvents.operation, "package_consumed"),
            ),
          )
          .limit(1);
        if (packageConsumption) {
          return { proceed: false, outcome: { status: "dive_returned" } };
        }
        return { proceed: false, outcome: { status: "unpaid" } };
      }

      // A refund is owed unconditionally. Only a Stripe capture can be reversed
      // from here; a counter/cash mark is owed one too, and staff issue it.
      if (payment.provider !== "stripe" || !payment.providerRef) {
        return { proceed: false, outcome: { status: "manual", reason: "not_stripe" } };
      }
      const refundCents = payment.amountCents ?? 0;
      if (refundCents <= 0) {
        // A Stripe payment with no recorded amount shouldn't happen; don't fire
        // a zero/blank refund — hand it to staff to reconcile.
        return { proceed: false, outcome: { status: "manual", reason: "not_refundable" } };
      }

      const account = await getShopStripeAccount(tx, input.shopId);
      if (!account || !canAcceptPayments(account)) {
        return { proceed: false, outcome: { status: "manual", reason: "not_connected" } };
      }
      return {
        proceed: true,
        plan: {
          refundCents,
          stripeAccountId: account.stripeAccountId,
          providerRef: payment.providerRef,
          currency: payment.currency,
        },
      };
    },
  );
  if (claim.status === "refused") return claim.outcome;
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
    if (result.refundId) await recordPaymentOperationStripeObject(db, intent.id, result.refundId);
    await db.transaction(async (tx) => {
      await setBookingPayment(tx, {
        shopId: input.shopId,
        bookingId: input.bookingId,
        status: "refunded",
        amountCents: plan.refundCents,
        currency: plan.currency,
        provider: "stripe",
        providerRef: result.refundId ?? plan.providerRef,
        note: input.owedAfterCancel
          ? "Refunded by staff: owed after the diver canceled"
          : "Auto-refunded: the shop canceled this departure",
        operation: input.owedAfterCancel ? "cancellation_refund" : "shop_cancellation_refund",
      });
      await countCheckoutRefund(tx, plan);
    });
    await resolvePaymentOperation(db, intent.id, { status: "succeeded" });
    return { status: "refunded", amountCents: plan.refundCents };
  }
  // Unanswered is not failed: see `refundBookingOnCancellation`.
  if (result.status === "unanswered") {
    await markPaymentOperationUnanswered(db, intent.id);
    return { status: "needs_reconciliation" };
  }
  await resolvePaymentOperation(db, intent.id, { status: "failed", errorMessage: result.status });
  if (result.status === "not_refundable") return { status: "manual", reason: "not_refundable" };
  if (result.status === "not_configured") return { status: "manual", reason: "not_connected" };
  return { status: "failed" };
}

/**
 * What a shop cancellation does with a seat's money when the person who called
 * it off may not refund (H-20261013-call-off-queues-refunds): nothing moves, and a captured seat reads
 * `queued`. Everything else reads exactly as {@link refundBookingOnShopCancellation}
 * would answer it, so the diver's mail is right for an unpaid seat, a package
 * dive and a seat already refunded. The queue itself is the derivable list of
 * captured seats on cancelled departures (the `shop_cancellation_refund` kind of `src/db/platform/unfinished.ts`).
 */
export async function queueBookingRefundOnShopCancellation(
  db: AppDb,
  input: { shopId: string; bookingId: string },
): Promise<ShopCancellationRefundOutcome> {
  const credit = await db.transaction((tx) =>
    releaseTripCreditForBooking(tx, input.shopId, input.bookingId),
  );
  const payment = await getBookingPayment(db, input.shopId, input.bookingId);
  if (
    credit.currentCreditReturned &&
    (payment?.provider === "trip_credit" || !isCapturedPaymentStatus(payment?.status))
  )
    return { status: "credit_returned" };
  if (payment?.status === "refunded") return { status: "already_refunded" };
  if (isCapturedPaymentStatus(payment?.status)) {
    return payment?.provider === "dive_package"
      ? { status: "dive_returned" }
      : { status: "queued" };
  }
  const [packageConsumption] = await db
    .select({ id: bookingPaymentEvents.id })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, input.shopId),
        eq(bookingPaymentEvents.bookingId, input.bookingId),
        eq(bookingPaymentEvents.operation, "package_consumed"),
      ),
    )
    .limit(1);
  return packageConsumption ? { status: "dive_returned" } : { status: "unpaid" };
}

/**
 * The money story a diver is told when the shop cancels, as a code — the
 * template picks the words (ADR 20260731-domain-layer-copy-leaks).
 *
 * `refund_owed` covers every way the reversal did not happen here: a counter
 * payment, a disconnected account, a Stripe refusal, a failure, a reversal
 * another pass is already making (`in_progress`), and one a human has to
 * reconcile against Stripe (`needs_reconciliation`). The diver reads the same
 * honest sentence in all of them — the shop owes them money and will be in
 * touch — because the difference between them is the shop's problem to solve,
 * not the diver's to understand. In particular `in_progress` is *not* told as
 * `refunded`: the pass that holds the claim may still fail, and a diver told
 * their money is on its way must not depend on that.
 */
export function shopCancellationPaymentStory(
  outcome: ShopCancellationRefundOutcome,
): "none" | "refunded" | "refund_owed" | "credit_returned" {
  if (outcome.status === "credit_returned") return "credit_returned";
  if (outcome.status === "unpaid" || outcome.status === "dive_returned") return "none";
  // `already_refunded` reads the same to the diver as a reversal this pass made
  // — the money is on its way back either way, and a resumed cascade must not
  // tell somebody who paid that they were never charged.
  if (outcome.status === "refunded" || outcome.status === "already_refunded") return "refunded";
  return "refund_owed";
}

/**
 * The money half of a shop-cancelled departure: refund every seat still active
 * on it, and report what happened to each so the caller's mail can say so.
 *
 * Reads the bookings itself rather than taking the notification recipient list,
 * because those two sets are not the same — a walk-in with no email address, or
 * a diver whose person row was erased, is unreachable but has just as much money
 * with the shop. Money comes back whether or not anyone can be told.
 */
export async function refundBookingsForShopCancelledTrip(
  db: AppDb,
  input: { shopId: string; tripId: string },
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<Map<string, ShopCancellationRefundOutcome>> {
  const seats = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(eq(bookings.shopId, input.shopId), eq(bookings.tripId, input.tripId), seatNotCancelled),
    );
  const outcomes = new Map<string, ShopCancellationRefundOutcome>();
  for (const seat of seats) {
    outcomes.set(
      seat.id,
      await refundBookingOnShopCancellation(
        db,
        { shopId: input.shopId, bookingId: seat.id },
        checkout,
      ),
    );
  }
  return outcomes;
}
