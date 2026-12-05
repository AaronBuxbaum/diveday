import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppDb, AppTransaction } from "@/db/client";
import { fareCheckout, tipCheckout } from "@/db/money/checkout-purpose";
import { recordCheckoutCollection } from "@/db/money/collection-ledger";
import { setBookingPaymentIfNotFinal } from "@/db/money/payments";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import type { BookingCheckout } from "@/db/schema";
import { bookingCheckoutBookings, bookingCheckouts, bookings } from "@/db/schema";
import {
  checkoutPaidKey,
  enqueueCheckoutIntegrationEvent,
  enqueueTipIntegrationEvent,
} from "@/db/shop-setup/integration-events";
import { type CheckoutProvider, sessionIsSettled } from "@/lib/money/payments/checkout";
import { allocateSettledTotal } from "@/lib/money/payments/settlement";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { attributableTotalCents, recordCheckoutStripeCustomer } from "./reads";

/**
 * Lock every seat a checkout covers, in id order, before anything touches the
 * checkout row itself. The one lock order for a seat and its checkout (issue
 * #2335): the expiring writers in `src/db/bookings/bookings/` hold the seat and then
 * retire its checkout, so every writer that also reaches the seat takes the
 * seats first too. Id order keeps two such writers over the same party from
 * deadlocking on each other.
 *
 * The link rows are written once, when the session is opened, and never moved,
 * so reading them before the checkout's own lock names the same seats the
 * cascade below writes.
 */
async function lockCheckoutSeatsBySessionId(
  tx: AppTransaction,
  stripeSessionId: string,
): Promise<void> {
  const seats = await tx
    .select({ bookingId: bookingCheckoutBookings.bookingId })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: locks whichever seat the session covers; a tip's one seat is harmless to lock
    .innerJoin(
      bookingCheckouts,
      and(
        eq(bookingCheckouts.id, bookingCheckoutBookings.checkoutId),
        eq(bookingCheckouts.shopId, bookingCheckoutBookings.shopId),
      ),
    )
    .where(eq(bookingCheckouts.stripeSessionId, stripeSessionId));
  await lockSeatsInOrder(
    tx,
    seats.map((seat) => seat.bookingId),
  );
}

/** `SELECT … FOR UPDATE` over these bookings, in id order. */
export async function lockSeatsInOrder(tx: AppTransaction, bookingIds: string[]): Promise<void> {
  if (bookingIds.length === 0) return;
  await boundLockWaits(tx);
  await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(inArray(bookings.id, bookingIds))
    .orderBy(asc(bookings.id))
    .for("update");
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

/**
 * Mark a checkout paid from Stripe's own evidence and cascade every covered
 * booking through the shared payment gate, both in one transaction so a
 * crash between the two writes can never leave the checkout "completed"
 * with a booking still unpaid. Idempotent and self-healing: an
 * already-completed checkout still re-runs the booking cascade (rather than
 * short-circuiting), so a replay repairs a booking-payment write that failed
 * after an earlier run's status update committed, instead of silently
 * no-op'ing forever. A booking already refunded or waived is never regressed
 * back to paid by a duplicate or out-of-order webhook (CR-004).
 */
export async function markCheckoutPaidBySessionId(
  db: AppDb,
  stripeSessionId: string,
  expectedAccountId?: string,
  /**
   * Stripe's own `amount_total` for the completed session — what actually
   * settled, after any discount Stripe applied. Recorded on the checkout and
   * split across the covered bookings below. Undefined/null means Stripe
   * reported no total (or the caller has none to offer, e.g. an internal
   * repair run): the covered bookings fall back to the amounts they were
   * asked for rather than being recorded as paying nothing.
   */
  settledTotalCents?: number | null,
  /** Stripe's reported tax total for the completed session. */
  settledTaxCents?: number | null,
  /**
   * Out-parameter: set `firstCompletion` true when THIS call is the one that
   * moved the checkout `pending -> completed`, and left false for a replay,
   * a repair run or a refusal. It is what lets the caller do something once
   * per payment (the party receipt, #2566) without a second durable flag: the
   * transition happens once, under the checkout's row lock. And
   * `reportedOverCeiling`: Stripe's total was more than DiveDay could have
   * asked for (the recorded figure is clamped to the ceiling), so it is not a
   * figure to read back to anyone: the receipt sends nothing.
   */
  outcome?: { firstCompletion: boolean; reportedOverCeiling?: boolean },
): Promise<BookingCheckout | null> {
  let firstCompletion = false;
  let reportedOverCeiling = false;
  const result = await db.transaction(async (tx) => {
    firstCompletion = false;
    reportedOverCeiling = false;
    // The seats first, then the checkout (issue #2335): the order every
    // writer that retires a pending checkout already takes (it holds the seat
    // it is changing, then expires the checkout quoting it). Taking the
    // checkout first and reaching each seat through the payment gate below was
    // the opposite order, and two transactions holding one row each is a
    // deadlock Postgres resolves by killing one of them.
    await lockCheckoutSeatsBySessionId(tx, stripeSessionId);
    // Locked (issue #2219): every writer that expires a pending checkout does
    // so in its own transaction (`setBookingParticipantType`, a reschedule, a
    // cancellation). Reading the status under the row's lock serializes this
    // decision against them, so an expiry that commits first is the status
    // checked below rather than one this completion silently overwrites.
    const [checkout] = await tx
      .select()
      .from(bookingCheckouts)
      // diveday:any-checkout-purpose: the one session lookup, which branches on purpose just below
      .where(eq(bookingCheckouts.stripeSessionId, stripeSessionId))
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

    // A tip settles nothing but itself (ADR 20260726-post-trip-tipping, issue
    // #2718): no seat, no payment gate, no party receipt. Checked on the locked
    // row, before any line below that reads the covered bookings.
    if (checkout.purpose === "tip") {
      return settleTipCheckout(tx, checkout, settledTotalCents);
    }

    // Anything besides `pending`/`completed` (most commonly `expired`) means
    // this checkout was already terminally disqualified locally — a departed
    // or cancelled trip, a booking that settled elsewhere, or (Codex finding)
    // a destination seat reactivated after this exact session was retired on
    // reschedule (`rescheduleBooking`, src/db/bookings/bookings/). Our local
    // `expired` write and Stripe's own session lifecycle are two separate
    // clocks: Stripe's hosted session can still genuinely be completed by an
    // old tab well after we've locally moved on, so a completion event
    // arriving for a disqualified checkout must never resurrect it into
    // `completed` and attribute a stale, no-longer-applicable price to
    // whatever the booking is now. `refreshCheckoutFromStripe` already
    // enforces this same "pending or completed only" invariant before ever
    // asking Stripe; this brings the webhook path in line with it. Note this
    // does NOT early-return on `completed` — a replay after a prior partial
    // run (checkout marked completed, but the payment write below never
    // landed) still needs to fall through and repair it below.
    if (checkout.status !== "pending" && checkout.status !== "completed") {
      // Never resurrected, but never dropped either (issue #2335): the
      // diver's card was charged, so the money goes on the Orders index for
      // staff to refund (`listPaidAfterCloseCheckouts`). Write-once: a
      // redelivery keeps the first report.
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
          .update(bookingCheckouts)
          .set({
            paidAfterCloseAt: checkout.paidAfterCloseAt ?? nowDate(),
            collectionNeedsReview:
              exactTotal === null || (checkout.taxEnabled && exactTax === null),
            settledTotalCents: exactTotal,
            taxCents: exactTax,
            paidAfterCloseCents: exactTotal ?? checkout.paidAfterCloseCents ?? checkout.totalCents,
          })
          .where(and(eq(bookingCheckouts.id, checkout.id), fareCheckout()));
      }
      await recordCheckoutCollection(tx, checkout.shopId, checkout.id);
      logPaidDisqualified(checkout, checkout.status);
      return null;
    }

    // Stripe's reported totals, kept only when they are usable figures. An
    // already-recorded total or tax amount is never overwritten — the first
    // completion's evidence stands; a later delivery may only fill in null.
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
    // Tax is added on top of the quoted, pre-tax total. Keep the same
    // proportional-allocation precondition as before, but widen it by the
    // Stripe-reported tax rather than treating a legitimate tax-inclusive
    // total as an overcharge. If tax evidence is absent, the conservative
    // pre-tax ceiling remains in force.
    const taxCeiling = checkout.taxEnabled ? (reportedTaxCents ?? checkout.taxCents ?? 0) : 0;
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

    // A held checkout stops the percent plan's monthly close for its shop
    // (`closePricingMonth`). A later read of Stripe whose figures agree with
    // themselves and with the total already recorded clears the hold, taking
    // its tax over the clamp the contradictory delivery left (money-ai-03).
    // One still over the asked total stays held for a person.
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
    const updated =
      checkout.status === "completed"
        ? // A replay over an already-completed checkout still backfills a
          // settled total the original completion never had (an older webhook
          // payload, an internal repair run), so the repaired payment rows
          // below are written from Stripe's figure rather than the asked one.
          clearsReview ||
          (checkout.settledTotalCents === null && settledCents !== null) ||
          (checkout.taxCents === null && taxCents !== null) ||
          (contradictoryTax && !checkout.collectionNeedsReview)
          ? ((
              await tx
                .update(bookingCheckouts)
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
                .where(and(eq(bookingCheckouts.id, checkout.id), fareCheckout()))
                .returning()
            )[0] ?? null)
          : checkout
        : ((
            await tx
              .update(bookingCheckouts)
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
                  eq(bookingCheckouts.id, checkout.id),
                  eq(bookingCheckouts.status, "pending"),
                  fareCheckout(),
                ),
              )
              .returning()
          )[0] ?? null);
    if (!updated) {
      if (checkout.status === "pending") logPaidDisqualified(checkout, "no_longer_pending");
      return null;
    }
    await recordCheckoutCollection(tx, updated.shopId, updated.id);
    firstCompletion = checkout.status === "pending";

    const linked = await tx
      .select({
        bookingId: bookingCheckoutBookings.bookingId,
        tripCents: bookingCheckoutBookings.tripCents,
        gearCents: bookingCheckoutBookings.gearCents,
        passThroughCents: bookingCheckoutBookings.passThroughCents,
      })
      .from(bookingCheckoutBookings)
      // diveday:any-checkout-purpose: the links of a checkout already read as a fare
      .where(eq(bookingCheckoutBookings.checkoutId, checkout.id));

    // What each diver actually paid, not what they were quoted. The session's
    // asked total is the sum of these per-booking asks (trip fee + that
    // diver's own gear) — by construction the same figure as `totalCents` —
    // and the settled total is split back across them in proportion, so a
    // promo discount lands on everyone it discounted and gear money is
    // attributed to the diver who rented it (PAY-H1/H2).
    const askedCentsFor = (tripCents: number | null, gearCents: number, passThroughCents: number) =>
      (tripCents ?? checkout.amountPerDiverCents) + gearCents + passThroughCents;
    // The one figure every per-booking amount is derived from. Stripe's own
    // settled total whenever there is one; otherwise the most this session can
    // have captured, worked out locally (PAY-M3, `attributableTotalCents`).
    // Always a number, so a completion is never refused and never recorded as
    // zero for want of a settled figure.
    const attributableCents =
      updated.settledTotalCents ?? attributableTotalCents(updated) + (updated.taxCents ?? 0);
    const allocation = allocateSettledTotal(
      linked.map((row) => ({
        key: row.bookingId,
        askedCents: askedCentsFor(row.tripCents, row.gearCents, row.passThroughCents),
      })),
      attributableCents,
    );
    const taxAllocation = allocateSettledTotal(
      linked.map((row) => ({
        key: row.bookingId,
        askedCents: askedCentsFor(row.tripCents, row.gearCents, row.passThroughCents),
      })),
      updated.taxCents ?? 0,
    );
    // A diver's own self-service cancel/reschedule (docs ADR
    // 20260727-diver-self-service-cancel) can leave this exact session still
    // open and payable in another tab; if they complete it after cancelling,
    // the booking it was for no longer exists to be marked paid. Attributing
    // captured money to a cancelled booking would read as "this seat is paid
    // for" when there's no seat. That check now lives inside
    // `setBookingPaymentIfNotFinal` itself, re-verified under the same lock
    // that guards the write — a plain SELECT here, before that lock is
    // acquired, would leave the same race the lock exists to close (Codex
    // finding). (The checkout itself is still marked completed above, so a
    // retried webhook delivery doesn't reprocess it.)
    for (const { bookingId, gearCents } of linked) {
      await tx
        .update(bookingCheckoutBookings)
        // diveday:any-checkout-purpose: the links of a checkout already read as a fare
        .set({ taxCents: taxAllocation.get(bookingId) ?? 0 })
        .where(
          and(
            eq(bookingCheckoutBookings.checkoutId, checkout.id),
            eq(bookingCheckoutBookings.bookingId, bookingId),
          ),
        );
      await setBookingPaymentIfNotFinal(tx, {
        shopId: checkout.shopId,
        bookingId,
        // A deposit checkout clears the readiness gate as deposit_paid; the
        // balance is collected later (staff order or a full checkout).
        status: checkout.isDeposit ? "deposit_paid" : "paid",
        // This diver's share of `attributableCents` above. With no discount
        // that is exactly what they were asked for (the split of a total equal
        // to the sum of the asks returns each ask unchanged); with a discount
        // it is their share of what the session can actually have captured,
        // which is what a later refund may reverse.
        //
        // Every discount flavor is now covered on the no-`amount_total` branch:
        // a shop-wide code and a trip-scoped last-minute deal both snapshot the
        // percent they applied onto the checkout row at session-creation time
        // (`applied_discount_percent`), so neither can be mistaken for an
        // undiscounted session. The one remaining class is a row written before
        // that column existed and completed only now — no snapshot exists to
        // read, so it keeps the conservative pre-column answer rather than a
        // guessed one; see `attributableTotalCents`.
        amountCents:
          allocation.get(bookingId) ??
          askedCentsFor(
            linked.find((row) => row.bookingId === bookingId)?.tripCents ?? null,
            gearCents,
            linked.find((row) => row.bookingId === bookingId)?.passThroughCents ?? 0,
          ),
        currency: checkout.currency,
        provider: "stripe",
        providerRef: checkout.stripeSessionId,
        // What caused the transition, for the append-only money trail. A
        // replayed delivery re-runs this cascade on purpose (self-healing), so
        // the trail only appends when something actually changed — see
        // `setBookingPayment` (ADR 20260803-booking-payment-events).
        operation: "checkout_settled",
        receiptSource: { checkoutId: checkout.id },
      });
    }
    // One sale for the shop's books (batch 6 item 9, H-20261014-checkouts-reach-the-books): the whole
    // checkout as one receipt naming the party lead, never one per seat.
    // Keyed on the checkout, so the self-healing replay above sends nothing
    // twice.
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

/**
 * Settle a post-trip tip from Stripe's evidence, under the checkout's row lock.
 * Idempotent: a completed tip is returned unchanged. Unlike a fare, an
 * `expired` tip still settles — DiveDay never retires a tip locally, so
 * `expired` only ever repeats Stripe's word, and Stripe charging the card is
 * the later, truer one. The settled figure is Stripe's own `amount_total`,
 * never more than the amount the diver chose. The tip reaches the shop's books
 * as income on its own line in the same transaction (batch 6 item 9,
 * H-20261014-checkouts-reach-the-books).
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
    .update(bookingCheckouts)
    .set({ status: "completed", completedAt: nowDate(), settledTotalCents: reported })
    .where(and(eq(bookingCheckouts.id, checkout.id), tipCheckout()))
    .returning();
  if (!updated) return null;
  await enqueueTipIntegrationEvent(tx, { shopId: updated.shopId, tipId: updated.id });
  return updated;
}

/**
 * Stripe reported this session's **delayed-notification payment failed**
 * (`checkout.session.async_payment_failed`, PAY-L1). Without this handler the
 * row sat `pending` forever: the session had already emitted
 * `checkout.session.completed` with `payment_status: "unpaid"` (which
 * deliberately settles nothing), the money then never arrived, and no later
 * event ever moved it — a permanent desync that kept offering the diver a dead
 * recovery link and kept the seat reading "awaiting payment" with nothing left
 * to await.
 *
 * Releases the pending state the way a failed payment should: `pending →
 * expired`, the existing terminal for "this local checkout is no longer
 * payable", plus `asyncPaymentFailedAt` recording *why* it is terminal. A
 * bank-debit-style payment that Stripe reports failed cannot be retried on the
 * same session, so the honest local state is the same one a timed-out session
 * gets; the timestamp is what keeps the two causes distinguishable without
 * teaching every consumer of `checkout_status` a new value (ADR
 * 20260803-async-payment-failed).
 *
 * **`booking_payments` is deliberately untouched.** An async payment that
 * never settled wrote no payment row in the first place — `markCheckoutPaid…`
 * is the only writer on this path and it never ran — so there is nothing to
 * release there, and writing `unpaid` would be the one thing that *could*
 * regress a booking a human had since marked paid or waived.
 *
 * Idempotent and state-machine-safe like its siblings, by the same mechanism
 * `markCheckoutExpiredBySessionId` uses: the update matches only a `pending`
 * row of the expected connected account, so a redelivery, a failure arriving
 * after a completion (`completed`), or one arriving after a local
 * disqualification (`expired`) all match nothing and return null. It can never
 * demote a settled checkout.
 */
export async function markCheckoutPaymentFailedBySessionId(
  db: AppDb,
  stripeSessionId: string,
  expectedAccountId?: string,
): Promise<BookingCheckout | null> {
  const [updated] = await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: a failed payment closes a fare or a tip alike
    .set({ status: "expired", asyncPaymentFailedAt: nowDate() })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, stripeSessionId),
        eq(bookingCheckouts.status, "pending"),
        // Defense-in-depth account cross-check (security review finding) —
        // see markCheckoutPaidBySessionId. A no-op condition when
        // expectedAccountId is undefined.
        expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, expectedAccountId),
      ),
    )
    .returning();
  return updated ?? null;
}

/** A Stripe-expired session can no longer be paid; pending → expired, payments untouched. */
export async function markCheckoutExpiredBySessionId(
  db: AppDb,
  stripeSessionId: string,
  expectedAccountId?: string,
): Promise<BookingCheckout | null> {
  const [updated] = await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: Stripe expiring a session closes a fare or a tip alike
    .set({ status: "expired" })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, stripeSessionId),
        eq(bookingCheckouts.status, "pending"),
        // Defense-in-depth account cross-check (security review finding) —
        // see markCheckoutPaidBySessionId. A no-op condition when
        // expectedAccountId is undefined.
        expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, expectedAccountId),
      ),
    )
    .returning();
  return updated ?? null;
}

/**
 * The webhook-less fallback, mirroring refreshOrderStatus: when the diver
 * lands back on the confirmation page with a checkout still pending, ask
 * Stripe directly. Payment state comes from the API response alone — the
 * return URL proves nothing (anyone can type it).
 */
export async function refreshCheckoutFromStripe(
  db: AppDb,
  shopId: string,
  checkoutId: string,
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select()
    .from(bookingCheckouts)
    // diveday:any-checkout-purpose: the fallback refresh serves the confirmation page's fare and the recap's tip
    .where(and(eq(bookingCheckouts.id, checkoutId), eq(bookingCheckouts.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  if (row.status !== "pending") return row;

  const result = await checkout.retrieveCheckoutSession(row.stripeAccountId, row.stripeSessionId);
  if (result.status !== "ok") return row;
  // The webhook-less fallback has to learn the same fact the webhook does: a
  // Customer id Stripe reports here is the only record erasure will ever get of
  // it (issue #1621). Recorded before the status branch so a session that ends
  // up expired still leaves the pointer behind.
  if (result.session.stripeCustomerId) {
    await recordCheckoutStripeCustomer(db, {
      stripeSessionId: row.stripeSessionId,
      stripeCustomerId: result.session.stripeCustomerId,
    });
  }
  if (sessionIsSettled(result.session)) {
    // The snapshot already carries Stripe's own settled total; pass it through
    // rather than dropping it, so this fallback path records the same money
    // the webhook path would have (PAY-H1/H2).
    return markCheckoutPaidBySessionId(
      db,
      row.stripeSessionId,
      undefined,
      result.session.amountTotalCents,
      result.session.taxAmountCents,
    );
  }
  if (result.session.stripeStatus === "expired") {
    return markCheckoutExpiredBySessionId(db, row.stripeSessionId);
  }
  return row;
}

/**
 * Re-reads Stripe for each of a shop's held fare checkouts in one currency and
 * hands its figures to the completion, which clears a hold Stripe's own read
 * now agrees with (`markCheckoutPaidBySessionId`). Run by the percent plan's
 * monthly close before it closes a month, because one held checkout stops that
 * shop's billing (evaluation 2026-12, money-ai-03). Returns how many stay held.
 */
export async function recheckCollectionReview(
  db: AppDb,
  shopId: string,
  currency: string,
  checkout: Pick<CheckoutProvider, "retrieveCheckoutSession">,
): Promise<number> {
  const held = await db
    .select({
      id: bookingCheckouts.id,
      stripeAccountId: bookingCheckouts.stripeAccountId,
      stripeSessionId: bookingCheckouts.stripeSessionId,
    })
    .from(bookingCheckouts)
    .where(
      and(
        eq(bookingCheckouts.shopId, shopId),
        eq(bookingCheckouts.currency, currency),
        eq(bookingCheckouts.collectionNeedsReview, true),
        fareCheckout(),
      ),
    )
    .orderBy(asc(bookingCheckouts.createdAt))
    .limit(25);
  let stillHeld = 0;
  for (const row of held) {
    const result = await checkout.retrieveCheckoutSession(row.stripeAccountId, row.stripeSessionId);
    if (result.status === "ok" && sessionIsSettled(result.session)) {
      await markCheckoutPaidBySessionId(
        db,
        row.stripeSessionId,
        row.stripeAccountId,
        result.session.amountTotalCents,
        result.session.taxAmountCents,
      );
      // Read back: a paid-after-close checkout's completion answers null either way.
      const [after] = await db
        .select({ held: bookingCheckouts.collectionNeedsReview })
        .from(bookingCheckouts)
        .where(and(eq(bookingCheckouts.id, row.id), fareCheckout()));
      if (after && !after.held) continue;
    }
    stillHeld += 1;
  }
  return stillHeld;
}
