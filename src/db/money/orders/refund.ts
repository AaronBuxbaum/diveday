import { and, eq, gte } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  awaitingStripeReconciliation,
  idempotencyKeyFor,
  markPaymentOperationUnanswered,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { Order, PaymentOperationIntent } from "@/db/schema";
import { orders, paymentOperationIntents } from "@/db/schema";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { nowDate } from "@/lib/time/clock";
import { stripeInvoiceOf } from "./create";
import { applyOrderUpdate } from "./settle";

/**
 * Why a refund attempt did not move money — a code, never a sentence; the UI
 * picks the words (docs ADR 20260731-domain-layer-copy-leaks).
 *
 * - `not_found` — no such order in this shop.
 * - `not_paid` — nothing captured to reverse (open, void, already refunded).
 * - `in_progress` — another refund of this same order is already at Stripe;
 *   refused *locally* rather than sent as a second reversal (PAY-L3).
 * - `invalid_amount` — a partial refund was asked for that is not a positive
 *   whole number of minor units, or is more than this order still holds. Its
 *   own code rather than `failed` because nothing was attempted and nothing
 *   is wrong at Stripe: the staffer typed a number and needs to see which
 *   number is wrong (ADR 20260806 — new failure modes get new codes).
 * - `not_invoiced` — the money was taken at the counter (cash or the shop's
 *   own card machine), so there is no Stripe charge to reverse; a mistake is
 *   corrected with `voidCounterOrder` (ADR 20261009-counter-payments).
 * - `failed` — Stripe refused the reversal, or the local write after it did.
 */
export type RefundOrderOutcome =
  | { status: "refunded"; order: Order }
  | {
      status:
        | "not_found"
        | "not_paid"
        | "in_progress"
        | "invalid_amount"
        | "needs_reconciliation"
        | "not_invoiced"
        | "failed";
    };

type OrderRefundClaim =
  | {
      status: "claimed";
      order: Order;
      invoice: NonNullable<ReturnType<typeof stripeInvoiceOf>>;
      intent: PaymentOperationIntent;
    }
  | {
      status:
        | "not_found"
        | "not_paid"
        | "in_progress"
        | "invalid_amount"
        | "needs_reconciliation"
        | "not_invoiced";
    };

/**
 * Whether a requested partial refund is a real amount of money this order can
 * still give back.
 *
 * Three refusals in one predicate, and each is a thing a form can produce: a
 * non-integer (`12.5` cents does not exist), a non-positive number (a refund
 * of zero moves nothing and a negative one is a *charge*), and more than the
 * order still holds. `Number.isSafeInteger` covers `NaN` and `Infinity` at the
 * same time, which is what an unparseable field arrives as.
 */
function isRefundableAmount(amountCents: number, remainingCents: number): boolean {
  return Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= remainingCents;
}

/**
 * Claim the sole in-flight refund of one order, under that order row's own
 * lock (PAY-L3).
 *
 * Before this, `refundOrder`'s only gate was a plain `SELECT` of
 * `orders.status`. Two staff taps (two tabs, a double-submitted form, a retry
 * after a slow response) both read `paid`, both minted their own intent — and
 * therefore their own distinct `Idempotency-Key`, which is deliberate and must
 * stay that way, since one payment intent covers a whole party and two genuine
 * refunds must not collapse into one (PAY-C1) — and both reached Stripe. The
 * only thing stopping the second reversal was Stripe rejecting an over-refund:
 * correct, but a network round trip's worth of trust in a refusal we can make
 * here.
 *
 * The shape is the house pattern from `createBookingRecord` (src/db/bookings/bookings/)
 * and `applyOrderUpdate` above: `SELECT … FOR UPDATE` on the always-existing
 * order row, then read-check-write entirely inside that lock. Two callers
 * serialize on the row, so the loser re-reads *after* the winner's intent has
 * committed and sees it.
 *
 * The transaction is deliberately short and commits **before** Stripe is
 * called, never around it: it exists to order two local decisions, not to hold
 * a database lock across a network round trip. That also keeps
 * `startPaymentOperation`'s durability contract intact (CR-005) — the intent is
 * committed on its own, ahead of the Stripe call it describes, so a crash
 * mid-call still leaves it for the stuck-payment read (`src/db/platform/unfinished.ts`) to surface.
 *
 * A claim is a guard for the duration of one Stripe round trip, never a
 * permanent lock: an intent still `started` past `PAYMENT_CLAIM_STALE_AFTER_MS` belonged to a
 * process that died and is ignored, exactly as `claimBookingsForCheckout`
 * treats an abandoned checkout claim. Past that horizon Stripe's own
 * over-refund rejection is the gate again — this lock is a second gate in
 * front of it, never a replacement for it.
 *
 * **PGlite caveat.** The repo's default test database is single-connection, so
 * `FOR UPDATE` never actually blocks there and a PGlite test cannot exhibit two
 * transactions genuinely inside this critical section at once — deleting the
 * `.for("update")` below would leave the whole PGlite suite green. What those
 * tests pin is the ordering and the refusal code; the lock's *presence* is
 * asserted under real contention in `src/db/money/refunds.postgres.test.ts`, which
 * runs only when `DIVEDAY_TEST_POSTGRES_URL` names a server (`src/test/postgres.ts`).
 *
 * `staleBefore` exists for the same reason `claimBookingsForCheckout`'s does:
 * `payment_operation_intents.started_at` is stamped by the *database's* clock
 * (`defaultNow()`), which `DIVEDAY_CLOCK` does not freeze, so a test that wants
 * to age an intent past the horizon has to express the bound against that same
 * clock (`dbNow`, src/test/db.ts). Production passes nothing and gets
 * `nowDate() - PAYMENT_CLAIM_STALE_AFTER_MS`, where app and database clocks agree to well
 * inside the five-minute window.
 */
async function claimOrderRefund(
  db: AppDb,
  shopId: string,
  orderId: string,
  staleBefore: Date = new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS),
  amountCents?: number,
): Promise<OrderRefundClaim> {
  return db.transaction(async (tx): Promise<OrderRefundClaim> => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.shopId, shopId)))
      .for("update");
    if (!order) return { status: "not_found" };
    // Before any intent is minted: a counter order has nothing at Stripe.
    const invoice = stripeInvoiceOf(order);
    if (!invoice) return { status: "not_invoiced" };
    // A part-refunded order still holds money, so it is still refundable.
    if (order.status !== "paid" && order.status !== "partly_refunded") {
      return { status: "not_paid" };
    }
    if (order.amountPaidCents <= 0) return { status: "not_paid" };
    // The bound is read *inside* the lock and against the row, never against
    // anything the caller sent, so two part-refunds that would together
    // overdraw the order cannot both pass: the second serializes behind the
    // first and sees the reduced figure. Stripe's own over-refund rejection
    // is still the authority behind this (ADR 20260806); this is the gate in
    // front of it, so the common typo never costs a network round trip.
    if (amountCents !== undefined && !isRefundableAmount(amountCents, order.amountPaidCents)) {
      return { status: "invalid_amount" };
    }

    const [live] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.shopId, shopId),
          eq(paymentOperationIntents.orderId, order.id),
          eq(paymentOperationIntents.kind, "refund"),
          eq(paymentOperationIntents.status, "started"),
          gte(paymentOperationIntents.startedAt, staleBefore),
        ),
      )
      .limit(1);
    if (live) return { status: "in_progress" };

    // A *stale* started refund is ordinarily abandoned work and is ignored, so
    // the button keeps working after a crash. One carrying a `stripeObjectId`
    // is not: that column is written the moment Stripe confirms a refund
    // exists, so it is durable evidence money already moved and only the local
    // write after it failed. Minting a fresh intent for it would mint a fresh
    // idempotency key (deliberately, PAY-C1) and Stripe would accept a second
    // reversal against the balance still on the charge.
    //
    // For a full refund this could not happen — Stripe's own over-refund
    // rejection caught it. A partial leaves refundable balance behind, which
    // removes that backstop and is what makes this check load-bearing rather
    // than belt-and-braces (issue #699 security review). It belongs on the
    // stuck-payment-operations panel, where a human reconciles it against the
    // Stripe dashboard, never behind a button that reverses more money. The
    // same goes for one marked unanswered: the refund was sent, no answer came
    // back, and Stripe may have made it (`UNANSWERED_BY_STRIPE`).
    const [settledByStripe] = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.shopId, shopId),
          eq(paymentOperationIntents.orderId, order.id),
          eq(paymentOperationIntents.kind, "refund"),
          eq(paymentOperationIntents.status, "started"),
          awaitingStripeReconciliation(),
        ),
      )
      .limit(1);
    if (settledByStripe) return { status: "needs_reconciliation" };

    const intent = await startPaymentOperation(tx, {
      shopId,
      kind: "refund",
      orderId: order.id,
    });
    return { status: "claimed", order, invoice, intent };
  });
}

/**
 * Refund a paid Stripe invoice — all of it, or part — and reopen its booking
 * payment gate.
 *
 * `options.amountCents` omitted reverses everything the order still holds, the
 * only behaviour there used to be. Given, it reverses that much and leaves the
 * rest: the four things a dive shop routinely does with money it is holding —
 * a policy step rather than a cliff, returning the fare and keeping the
 * non-refundable fee, releasing one diver out of a party that booked on one
 * shared checkout, and the goodwill half-refund when weather cuts a boat short
 * — were each impossible while every refund was total (issue #699).
 *
 * **What is recorded is what Stripe says it reversed**, never what was asked
 * for. `refunded_cents` rises by `result.amountCents` and `amount_paid_cents`
 * falls by the same figure, so a Stripe-side disagreement (a rounding rule, a
 * reversal somebody made in the dashboard) lands in the ledger as the truth
 * rather than as a silent drift between two systems.
 */
export async function refundOrder(
  db: AppDb,
  shopId: string,
  orderId: string,
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
  options: {
    /** Part of the held amount, in minor units. Omitted refunds all of it. */
    amountCents?: number;
    /** See {@link claimOrderRefund} — the abandoned-attempt horizon, for tests. */
    staleBefore?: Date;
  } = {},
): Promise<RefundOrderOutcome> {
  // Durable evidence before calling Stripe, and a deterministic idempotency
  // key so a retry of this same refund attempt converges on the one Stripe
  // refund already issued rather than refunding the diver twice (CR-005) —
  // now written under the order row's lock, so a *second* attempt is refused
  // locally instead of racing this one to Stripe (PAY-L3).
  const claim = await claimOrderRefund(
    db,
    shopId,
    orderId,
    options.staleBefore,
    options.amountCents,
  );
  if (claim.status !== "claimed") return { status: claim.status };
  const { order, invoice, intent } = claim;

  const result = await invoicing.refundInvoice(
    invoice.stripeAccountId,
    invoice.stripeInvoiceId,
    idempotencyKeyFor(intent.id),
    options.amountCents,
  );
  if (result.status === "unanswered") {
    // Never `failed`: the reversal may exist, and a failed intent is one
    // `claimOrderRefund` would retry past with a fresh idempotency key.
    await markPaymentOperationUnanswered(db, intent.id);
    return { status: "needs_reconciliation" };
  }
  if (result.status !== "refunded") {
    await resolvePaymentOperation(db, intent.id, { status: "failed", errorMessage: result.status });
    return { status: "failed" };
  }
  // Durable the moment Stripe confirms the refund exists — before the local
  // update below that could still fail (CR-005).
  if (result.refundId) await recordPaymentOperationStripeObject(db, intent.id, result.refundId);
  // Stripe's figure first, the requested one only as a fallback for a provider
  // that reports no amount, and the whole held balance when neither says
  // otherwise — which is the pre-existing full-refund case, unchanged.
  //
  // Handed over as a **delta**: `order` is the snapshot `claimOrderRefund` read
  // before the Stripe round trip, and that claim's lock was released when its
  // transaction committed. `applyOrderUpdate` applies this against the row it
  // locks itself, and derives the resulting status from what is left there —
  // so two refunds that straddle the stale horizon add up instead of the later
  // one erasing the earlier (issue #699 security review). The clamp lives
  // there too, against the figure that is actually current.
  const reversedCents = result.amountCents ?? options.amountCents ?? order.amountPaidCents;
  const updated = await applyOrderUpdate(db, order, {
    // Overridden inside the lock once `reverseCents` is resolved; named here
    // so the patch stays a legal `OrderStatus` shape.
    status: "refunded",
    reverseCents: reversedCents,
  });
  // **Resolved only once the local write lands.** Marking the intent
  // `succeeded` before checking `updated` left a hole in the very guard above:
  // `claimOrderRefund` matches a stalled attempt by `status = "started"` **and**
  // a non-null `stripe_object_id`, and a resolved intent matches neither. So a
  // null return here — Stripe reversed the money, the local write failed — used
  // to close the intent, and the next attempt claimed cleanly, minted a fresh
  // idempotency key, and sent a *second real reversal*. Left `started`, the
  // intent keeps its refund id and the next attempt gets `needs_reconciliation`
  // instead. A thrown error already behaved this way; only the null path
  // escaped (CodeRabbit review on PR #949).
  //
  // `failed` stays the honest answer for staff — but the door they come back
  // through is reconciliation now, not another payout.
  if (!updated) return { status: "failed" };
  await resolvePaymentOperation(db, intent.id, { status: "succeeded" });
  return { status: "refunded", order: updated };
}
