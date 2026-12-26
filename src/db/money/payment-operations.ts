import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import { countRefundToSeat } from "@/db/money/checkout-shares";
import { allOf, anyOf } from "@/db/platform/conditions";
import { asInteger } from "@/db/platform/sql-values";
import type { PaymentOperationIntent, PaymentOperationKind } from "@/db/schema";
import { bookings, paymentOperationIntents } from "@/db/schema";
import { groupHoldAllowsPayment } from "@/db/trips/group-hold-lapse";
import { seatHeld } from "@/db/trips/trips-queries";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { nowDate } from "@/lib/time/clock";

/** Known source reconciliation cannot become safe merely by waiting. */
export const SETTLEMENT_AFTER_FINAL_STATE = "settlement_after_final_state";
export const SETTLEMENT_SOURCE_MISMATCH = "settlement_source_mismatch";
export const SETTLEMENT_ON_CANCELLED_SEAT = "settlement_on_cancelled_seat";
export const REFUND_FAILURE_ATTRIBUTION = "refund_failed_attribution";
const HELD_SETTLEMENTS = [
  SETTLEMENT_AFTER_FINAL_STATE,
  SETTLEMENT_SOURCE_MISMATCH,
  SETTLEMENT_ON_CANCELLED_SEAT,
];

export function notAHeldSettlement(): SQL {
  return anyOf(
    isNull(paymentOperationIntents.errorMessage),
    notInArray(paymentOperationIntents.errorMessage, HELD_SETTLEMENTS),
  );
}

export function stopsHandMarks(): SQL {
  return allOf(
    eq(paymentOperationIntents.kind, "refund"),
    eq(paymentOperationIntents.status, "started"),
    anyOf(
      isNull(paymentOperationIntents.errorMessage),
      ne(paymentOperationIntents.errorMessage, REFUND_FAILURE_ATTRIBUTION),
    ),
  );
}

export function refundAtStripe(): SQL {
  return allOf(
    eq(paymentOperationIntents.kind, "refund"),
    eq(paymentOperationIntents.status, "started"),
    isNull(paymentOperationIntents.errorMessage),
    anyOf(
      isNotNull(paymentOperationIntents.stripeObjectId),
      gt(
        paymentOperationIntents.startedAt,
        new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS),
      ),
    ),
  );
}

export function cameBackToNoSeatYet(): SQL {
  return allOf(
    eq(paymentOperationIntents.kind, "refund"),
    eq(paymentOperationIntents.status, "started"),
    eq(paymentOperationIntents.errorMessage, REFUND_FAILURE_ATTRIBUTION),
    gt(paymentOperationIntents.amountCents, 0),
  );
}

export function isReconciliationHold(intent: PaymentOperationIntent): boolean {
  return (
    intent.status === "started" &&
    intent.errorMessage !== null &&
    HELD_SETTLEMENTS.includes(intent.errorMessage)
  );
}

type HeldSource = { orderId: string } | { checkoutId: string };

function holdOnSource(source: HeldSource): SQL {
  return "orderId" in source
    ? eq(paymentOperationIntents.orderId, source.orderId)
    : eq(paymentOperationIntents.checkoutId, source.checkoutId);
}

export function undrawnSettlementHold(): SQL {
  return allOf(
    eq(paymentOperationIntents.status, "started"),
    inArray(paymentOperationIntents.errorMessage, [
      SETTLEMENT_AFTER_FINAL_STATE,
      SETTLEMENT_SOURCE_MISMATCH,
    ]),
  );
}

export async function hasUndrawnSettlementHold(
  db: DbExecutor,
  shopId: string,
  source: HeldSource,
): Promise<boolean> {
  const rows = await db
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        holdOnSource(source),
        undrawnSettlementHold(),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function heldForTheDesk(
  db: DbExecutor,
  shopId: string,
  source: HeldSource,
  still?: SQL,
): Promise<boolean> {
  const rows = await db
    .select({ id: paymentOperationIntents.id })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        holdOnSource(source),
        inArray(paymentOperationIntents.errorMessage, HELD_SETTLEMENTS),
        still,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function everWaitedForTheDesk(
  db: DbExecutor,
  { shopId, bookingId }: { shopId: string; bookingId: string },
  source: HeldSource,
): Promise<boolean> {
  return heldForTheDesk(db, shopId, source, eq(paymentOperationIntents.bookingId, bookingId));
}

export async function waitsForTheDesk(
  db: DbExecutor,
  shopId: string,
  source: HeldSource,
): Promise<boolean> {
  return heldForTheDesk(db, shopId, source, eq(paymentOperationIntents.status, "started"));
}

export async function markReconciliationHoldHandled(
  db: AppDb,
  input: { shopId: string; holdId: string; actorPersonId: string },
): Promise<"handled" | "not_found"> {
  return db.transaction(async (tx) => {
    const [handled] = await tx
      .update(paymentOperationIntents)
      .set({
        status: "succeeded",
        resolvedAt: nowDate(),
        markedHandledByPersonId: input.actorPersonId,
      })
      .where(
        and(
          eq(paymentOperationIntents.id, input.holdId),
          eq(paymentOperationIntents.shopId, input.shopId),
          eq(paymentOperationIntents.status, "started"),
          inArray(paymentOperationIntents.errorMessage, HELD_SETTLEMENTS),
        ),
      )
      .returning({ bookingId: paymentOperationIntents.bookingId });
    if (!handled) return "not_found";
    if (handled.bookingId)
      await recordShopActivity(tx, {
        shopId: input.shopId,
        actorPersonId: input.actorPersonId,
        write: { code: "payment_hold_handled", bookingId: handled.bookingId },
      });
    return "handled";
  });
}

export function cancelledSeatHoldWithMoney(): SQL {
  return allOf(
    eq(paymentOperationIntents.kind, "refund"),
    eq(paymentOperationIntents.errorMessage, SETTLEMENT_ON_CANCELLED_SEAT),
    or(
      eq(paymentOperationIntents.status, "started"),
      and(
        isNotNull(paymentOperationIntents.markedHandledByPersonId),
        gt(paymentOperationIntents.amountCents, 0),
      ),
    ),
  );
}

export async function finishRefundedSettlementHolds(
  db: DbExecutor,
  shopId: string,
  source: HeldSource,
  refundedCents: number,
): Promise<void> {
  await db
    .update(paymentOperationIntents)
    .set({ status: "succeeded", resolvedAt: resolvedAtOnce() })
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        cancelledSeatHoldWithMoney(),
        holdOnSource(source),
        lte(paymentOperationIntents.amountCents, refundedCents),
      ),
    );
}

function resolvedAtOnce(): SQL {
  return sql`coalesce(${paymentOperationIntents.resolvedAt}, ${nowDate().toISOString()}::timestamptz)`;
}

export async function cancelledSeatHoldsWithMoney(
  db: DbExecutor,
  shopId: string,
  checkoutId: string,
): Promise<(Pick<PaymentOperationIntent, "id" | "status"> & { amountCents: number })[]> {
  return db
    .select({
      id: paymentOperationIntents.id,
      amountCents: sql`coalesce(${paymentOperationIntents.amountCents}, 0)`.mapWith(asInteger),
      status: paymentOperationIntents.status,
    })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        cancelledSeatHoldWithMoney(),
        eq(paymentOperationIntents.checkoutId, checkoutId),
      ),
    );
}

export async function drawDownCancelledSeatHold(
  db: DbExecutor,
  shopId: string,
  hold: { id: string; amountCents: number },
  refundedCents: number,
  countedOnSeats: ReadonlyMap<string, number> = new Map(),
): Promise<void> {
  const stillHeldCents = hold.amountCents - refundedCents;
  const [drawn] = await db
    .update(paymentOperationIntents)
    .set(
      stillHeldCents > 0
        ? { amountCents: stillHeldCents }
        : { amountCents: 0, status: "succeeded", resolvedAt: resolvedAtOnce() },
    )
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        eq(paymentOperationIntents.id, hold.id),
        cancelledSeatHoldWithMoney(),
        eq(paymentOperationIntents.amountCents, hold.amountCents),
      ),
    )
    .returning({
      bookingId: paymentOperationIntents.bookingId,
      checkoutId: paymentOperationIntents.checkoutId,
    });
  if (drawn?.bookingId && drawn.checkoutId) {
    const { bookingId, checkoutId } = drawn;
    const uncountedCents = refundedCents - (countedOnSeats.get(bookingId) ?? 0);
    await countRefundToSeat(db, { shopId, bookingId, checkoutId }, uncountedCents);
  }
}

export function immediatePaymentReconciliation(): SQL {
  return allOf(
    eq(paymentOperationIntents.status, "started"),
    inArray(paymentOperationIntents.errorMessage, [
      ...HELD_SETTLEMENTS,
      REFUND_FAILURE_ATTRIBUTION,
    ]),
  );
}

export type StartPaymentOperationInput = {
  shopId: string;
  kind: PaymentOperationKind;
  tripId?: string;
  bookingId?: string;
  orderId?: string;
  checkoutId?: string;
};

/**
 * Write the durable "about to call Stripe" record and commit it on its own —
 * deliberately not inside the transaction that will later hold the local
 * order/checkout row, because that transaction can't exist yet (nothing local
 * is known until Stripe responds) and a row that only commits alongside a
 * later write is not durable against a crash between the two (CR-005).
 */
export async function startPaymentOperation(
  db: DbExecutor,
  input: StartPaymentOperationInput,
): Promise<PaymentOperationIntent> {
  const [intent] = await db
    .insert(paymentOperationIntents)
    .values({
      shopId: input.shopId,
      kind: input.kind,
      tripId: input.tripId ?? null,
      bookingId: input.bookingId ?? null,
      orderId: input.orderId ?? null,
      checkoutId: input.checkoutId ?? null,
    })
    .returning();
  if (!intent) throw new Error("startPaymentOperation: insert returned no row");
  return intent;
}

/**
 * Durably record the Stripe object id the moment Stripe confirms it exists —
 * its own committed write, deliberately *before* the local order/checkout/
 * payment write that follows. That local write can still fail (a crash, a
 * dropped connection); if it does, the intent is left `started` but with
 * `stripeObjectId` already on it, so the stuck-payment read (`src/db/platform/unfinished.ts`) gives an
 * operator the one thing they need to find the object in the Stripe
 * dashboard and reconcile it by hand — the reconciliation clue a crash right
 * after this point would otherwise have taken with it (CR-005).
 */
// no-shop-ok: keyed by the intent this same attempt started, never by an id a request sends
export async function recordPaymentOperationStripeObject(
  db: DbExecutor,
  intentId: string,
  stripeObjectId: string,
): Promise<void> {
  await db
    .update(paymentOperationIntents)
    .set({ stripeObjectId })
    .where(eq(paymentOperationIntents.id, intentId));
}

/**
 * The mark an intent carries when its Stripe call went out and no answer came
 * back: a timeout, a reset connection, a body that never arrived. Stripe may
 * have done the thing, so the intent is **not** resolved `failed`: it stays
 * `started` with this as its `errorMessage`, which the stuck-payment read (`src/db/platform/unfinished.ts`)
 * shows a human once it ages, and which every refund claim refuses on
 * ({@link awaitingStripeReconciliation}). Resolving it `failed` was what let a
 * second Refund press mint a fresh idempotency key and reverse the money a
 * second time.
 */
const UNANSWERED_BY_STRIPE = "unanswered";

/** Leave the intent `started`, marked {@link UNANSWERED_BY_STRIPE}. */
// no-shop-ok: keyed by the intent this same attempt started, never by an id a request sends
export async function markPaymentOperationUnanswered(
  db: DbExecutor,
  intentId: string,
): Promise<void> {
  await db
    .update(paymentOperationIntents)
    .set({ errorMessage: UNANSWERED_BY_STRIPE })
    .where(eq(paymentOperationIntents.id, intentId));
}

/**
 * The `started` intents a refund claim must refuse on rather than retry past,
 * stale or not: one Stripe confirmed (`stripeObjectId` written) and one Stripe
 * never answered. Either may be money that already moved, and a new attempt is
 * a new idempotency key Stripe would honour. Combine with the claim's own
 * `status = 'started'` and scope conditions.
 */
export function awaitingStripeReconciliation(): SQL {
  return anyOf(
    isNotNull(paymentOperationIntents.stripeObjectId),
    eq(paymentOperationIntents.errorMessage, UNANSWERED_BY_STRIPE),
  );
}

/**
 * A dashboard refund on a party checkout that no seat carries yet
 * (`parkStripeReversal` in `src/db/money/refunds/cancellation.ts`): a `started`
 * refund intent on a checkout, parked with the `unattributed_refund` note and
 * the amount still to match. Status is the caller's to add.
 */
export function heldUnattributedRefund(): SQL {
  return allOf(
    eq(paymentOperationIntents.kind, "refund"),
    isNotNull(paymentOperationIntents.checkoutId),
    isNotNull(paymentOperationIntents.amountCents),
    like(paymentOperationIntents.errorMessage, "unattributed\\_refund:%"),
  );
}

export type ResolvePaymentOperationInput = {
  status: "succeeded" | "failed";
  stripeObjectId?: string;
  errorMessage?: string;
};

/**
 * Record how the Stripe call this intent describes actually resolved. On
 * success this is the *second* write for a call that got a Stripe object —
 * `recordPaymentOperationStripeObject` already made the id durable before
 * the risky local write ran; this just closes the intent out once that
 * local write also succeeded.
 */
// no-shop-ok: keyed by the intent this same attempt started, never by an id a request sends
export async function resolvePaymentOperation(
  db: DbExecutor,
  intentId: string,
  input: ResolvePaymentOperationInput,
): Promise<void> {
  await db
    .update(paymentOperationIntents)
    .set({
      status: input.status,
      ...(input.stripeObjectId ? { stripeObjectId: input.stripeObjectId } : {}),
      errorMessage: input.errorMessage ?? null,
      resolvedAt: nowDate(),
    })
    .where(eq(paymentOperationIntents.id, intentId));
}

/**
 * Deterministic Stripe `Idempotency-Key` material for one intent, optionally
 * scoped to one step of a multi-request operation (invoice creation is
 * customer → invoiceitem(s) → invoice → finalize, each its own POST). Reusing
 * the intent's own id means a retry of the same logical attempt — a lost
 * response, a redeployed process picking up where a crashed one left off —
 * always resolves to the same Stripe idempotency key, so Stripe itself
 * collapses the retry onto the original object instead of creating a second
 * one (CR-005).
 */
export function idempotencyKeyFor(intentId: string, step?: string): string {
  return step ? `${intentId}:${step}` : intentId;
}

/**
 * Atomically claim a set of bookings for one in-flight checkout attempt, so a
 * second concurrent `startBookingCheckout` call for an overlapping party can
 * never also proceed to Stripe — closing the "concurrent starts create
 * multiple payable sessions" race CR-005 targets. Each `UPDATE ... WHERE
 * pending_checkout_intent_id IS NULL` is atomic per row under Postgres's
 * standard row-locking: two racing claims on the same booking serialize, and
 * the loser's WHERE clause re-evaluates against the winner's committed
 * write and finds the row no longer eligible.
 *
 * A booking claimed by an intent that started long enough ago to be
 * considered abandoned (a crashed process that never resolved it) is
 * self-healingly freed first — a claim is a short-lived guard for the
 * duration of one Stripe round trip, never a permanent lock a dead process
 * can leave stuck on a seat forever.
 *
 * Returns false (claiming nothing) if any requested booking is genuinely
 * held by another live attempt; the caller should not proceed to Stripe.
 */
export async function claimBookingsForCheckout(
  db: AppDb,
  input: { shopId: string; bookingIds: string[]; intentId: string; staleBefore?: Date },
): Promise<boolean> {
  const staleBefore =
    input.staleBefore ?? new Date(nowDate().getTime() - PAYMENT_CLAIM_STALE_AFTER_MS);
  return db.transaction(async (tx) => {
    const staleIntents = await tx
      .select({ id: paymentOperationIntents.id })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.kind, "checkout_session"),
          eq(paymentOperationIntents.status, "started"),
          lt(paymentOperationIntents.startedAt, staleBefore),
        ),
      );
    if (staleIntents.length > 0) {
      await tx
        .update(bookings)
        .set({ pendingCheckoutIntentId: null })
        .where(
          and(
            inArray(bookings.id, input.bookingIds),
            eq(bookings.shopId, input.shopId),
            inArray(
              bookings.pendingCheckoutIntentId,
              staleIntents.map((row) => row.id),
            ),
          ),
        );
    }

    const claimed = await tx
      .update(bookings)
      .set({ pendingCheckoutIntentId: input.intentId })
      .where(
        and(
          inArray(bookings.id, input.bookingIds),
          eq(bookings.shopId, input.shopId),
          seatHeld,
          isNull(bookings.pendingCheckoutIntentId),
          groupHoldAllowsPayment(nowDate()),
        ),
      )
      .returning({ id: bookings.id });

    if (claimed.length !== input.bookingIds.length) {
      // Partial claim: give back what we just took so a failed attempt never
      // leaves a booking blocked on its own losing claim.
      if (claimed.length > 0) {
        await tx
          .update(bookings)
          .set({ pendingCheckoutIntentId: null })
          .where(
            and(
              inArray(
                bookings.id,
                claimed.map((row) => row.id),
              ),
              eq(bookings.pendingCheckoutIntentId, input.intentId),
            ),
          );
      }
      return false;
    }
    return true;
  });
}

/** Release the claim once the attempt has resolved, win or lose. */
export async function releaseBookingCheckoutClaim(
  db: DbExecutor,
  { shopId, bookingIds, intentId }: { shopId: string; bookingIds: string[]; intentId: string },
): Promise<void> {
  if (bookingIds.length === 0) return;
  await db
    .update(bookings)
    .set({ pendingCheckoutIntentId: null })
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.id, bookingIds),
        eq(bookings.pendingCheckoutIntentId, intentId),
      ),
    );
}
