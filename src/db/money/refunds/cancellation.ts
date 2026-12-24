import { and, eq } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { releaseTripCreditForBooking } from "@/db/money/trip-credit-release";
import { bookings, includingDeleted, paymentOperationIntents, tripsWithDeleted } from "@/db/schema";
import { cancellationWindowOutcome, refundOnCancellation } from "@/lib/money/deposits";
import type { AfterDeadline } from "@/lib/money/owed-after-cancel";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { nextSourceToRefund, refundSeat } from "./seat-refund";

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
  afterDeadline?: AfterDeadline;
  /** Injectable for tests; defaults to now. */
  now?: Date;
  /** See {@link claimBookingRefund} — the abandoned-attempt horizon, for tests. */
  staleBefore?: Date;
};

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

  return refundSeat<CancellationRefundOutcome>(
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
      const spentPassOrCredit =
        payment.provider === "dive_package" || payment.provider === "trip_credit";
      const refundsLate = input.afterDeadline === "refund" && !spentPassOrCredit;
      if (window === "forfeit" && !refundsLate) {
        return { proceed: false, outcome: { status: "forfeit" } };
      }

      // A refund is owed. Only a Stripe-captured payment can be auto-reversed
      // here; a counter/cash mark (provider not "stripe", commonly with no
      // recorded amount) is owed a refund too but staff must issue it — never
      // silently drop it as "unpaid" just because the amount wasn't recorded.
      const refundCents =
        payment.amountCents === null || window === "forfeit"
          ? payment.amountCents
          : refundOnCancellation(row.trip, payment.amountCents, now).refundCents;
      if (payment.provider !== "stripe" || !payment.providerRef || refundCents === null) {
        return { proceed: false, outcome: { status: "manual", reason: "not_stripe" } };
      }
      if (refundCents <= 0) {
        return { proceed: false, outcome: { status: "manual", reason: "not_refundable" } };
      }

      const account = await getShopStripeAccount(tx, input.shopId);
      if (!account || !canAcceptPayments(account)) {
        return { proceed: false, outcome: { status: "manual", reason: "not_connected" } };
      }
      const { stripeAccountId } = account;
      const source = await nextSourceToRefund(tx, {
        ...payment,
        providerRef: payment.providerRef,
        amountCents: refundCents,
      });
      if (!source) {
        return { proceed: false, outcome: { status: "manual", reason: "not_refundable" } };
      }
      return {
        proceed: true,
        plan: { ...source, stripeAccountId, currency: payment.currency },
      };
    },
    {
      note: "Auto-refunded on cancellation",
      operation: "cancellation_refund",
    },
    checkout,
  );
}
