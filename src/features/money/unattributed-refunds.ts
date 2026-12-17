import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb } from "@/db/client";
import { recordShopActivityWithin } from "@/db/day/shop-activity";
import { heldUnattributedRefund } from "@/db/money/payment-operations";
import { setBookingPayment } from "@/db/money/payments";
import { fareCheckouts } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  includingDeleted,
  includingRemoved,
  paymentOperationIntents,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";

/**
 * A dashboard refund names an amount, never a seat, so on a party checkout it waits here for staff
 * to pick the seat; no automatic refund of those seats runs until it is matched. Money never moves
 * from here: Stripe already moved it.
 */

type UnattributedRefundSeat = {
  bookingId: string;
  diverName: string;
  /** What this seat still holds from the checkout's payment. */
  heldCents: number;
};

export type UnattributedRefund = {
  intentId: string;
  checkoutId: string;
  /** Refunded in Stripe and carried by no seat yet. */
  amountCents: number;
  currency: string;
  /** The charge the refund came off — what a shop searches its dashboard for. */
  chargeId: string | null;
  refundedAt: Date;
  tripId: string;
  tripTitle: string | null;
  tripStartsAt: Date | null;
  /** The checkout's seats that still hold money from it: the choices. */
  seats: UnattributedRefundSeat[];
};

const QUEUE_LIMIT = 50;

export async function listUnattributedRefunds(
  db: AppDb,
  shopId: string,
): Promise<UnattributedRefund[]> {
  if (!isUuid(shopId)) return [];
  const held = await db
    .select({
      intentId: paymentOperationIntents.id,
      checkoutId: fareCheckouts.id,
      amountCents: paymentOperationIntents.amountCents,
      chargeId: paymentOperationIntents.stripeObjectId,
      refundedAt: paymentOperationIntents.startedAt,
      currency: fareCheckouts.currency,
      sessionId: fareCheckouts.stripeSessionId,
      tripId: fareCheckouts.tripId,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
    })
    .from(paymentOperationIntents)
    .innerJoin(
      fareCheckouts,
      and(
        eq(fareCheckouts.id, paymentOperationIntents.checkoutId),
        eq(fareCheckouts.shopId, paymentOperationIntents.shopId),
      ),
    )
    .leftJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, fareCheckouts.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        eq(paymentOperationIntents.status, "started"),
        heldUnattributedRefund(),
        gt(paymentOperationIntents.amountCents, 0),
      ),
    )
    .orderBy(
      asc(paymentOperationIntents.startedAt),
      asc(tripsWithDeleted.title),
      asc(paymentOperationIntents.amountCents),
      asc(paymentOperationIntents.id),
    )
    .limit(QUEUE_LIMIT);
  if (held.length === 0) return [];

  const checkoutIds = [...new Set(held.map((row) => row.checkoutId))];
  const seatRows = await db
    .select({
      checkoutId: checkoutBookingsOfEitherPurpose.checkoutId,
      bookingId: checkoutBookingsOfEitherPurpose.bookingId,
      diverName: peopleWithRemoved.fullName,
      heldCents: bookingPayments.amountCents,
      manualHeldCents: bookingPayments.manualHeldCents,
      providerRef: bookingPayments.providerRef,
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId),
        eq(bookings.shopId, checkoutBookingsOfEitherPurpose.shopId),
      ),
    )
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .innerJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, bookings.shopId)),
    )
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        inArray(checkoutBookingsOfEitherPurpose.checkoutId, checkoutIds),
        inArray(bookingPayments.status, [...capturedPaymentStatuses]),
        gt(bookingPayments.amountCents, 0),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName), asc(bookings.id));

  return held.map((row) => ({
    intentId: row.intentId,
    checkoutId: row.checkoutId,
    amountCents: row.amountCents ?? 0,
    currency: row.currency,
    chargeId: row.chargeId,
    refundedAt: row.refundedAt,
    tripId: row.tripId,
    tripTitle: row.tripTitle,
    tripStartsAt: row.tripStartsAt,
    seats: seatRows
      .filter(
        (seat) =>
          seat.checkoutId === row.checkoutId &&
          seat.providerRef === row.sessionId &&
          (seat.heldCents ?? 0) > seat.manualHeldCents,
      )
      .map((seat) => ({
        bookingId: seat.bookingId,
        diverName: seat.diverName,
        heldCents: Math.max(0, (seat.heldCents ?? 0) - seat.manualHeldCents),
      })),
  }));
}

/** `not_found` covers an already fully matched refund, so a second tap never refunds a seat twice. */
export type AttributeUnattributedRefundOutcome =
  | { status: "attributed"; remainingCents: number }
  | { status: "not_found" | "not_on_checkout" | "nothing_held" };

/**
 * The seat's lock, then the held row's, so a double tap spends the amount once. The caller
 * authorizes: owner or manager, behind the money step-up.
 */
export async function attributeUnattributedRefund(
  db: AppDb,
  input: { shopId: string; intentId: string; bookingId: string; actorPersonId: string },
): Promise<AttributeUnattributedRefundOutcome> {
  const { shopId, intentId, bookingId } = input;
  if (!isUuid(shopId) || !isUuid(intentId) || !isUuid(bookingId)) return { status: "not_found" };

  return db.transaction(async (tx): Promise<AttributeUnattributedRefundOutcome> => {
    const heldNow = and(
      eq(paymentOperationIntents.id, intentId),
      eq(paymentOperationIntents.shopId, shopId),
      eq(paymentOperationIntents.status, "started"),
      heldUnattributedRefund(),
      gt(paymentOperationIntents.amountCents, 0),
    );
    const [peek] = await tx
      .select({ checkoutId: paymentOperationIntents.checkoutId })
      .from(paymentOperationIntents)
      .where(heldNow)
      .limit(1);
    if (!peek?.checkoutId) return { status: "not_found" };

    const [checkout] = await tx
      .select()
      .from(fareCheckouts)
      .where(and(eq(fareCheckouts.id, peek.checkoutId), eq(fareCheckouts.shopId, shopId)))
      .limit(1);
    if (!checkout) return { status: "not_found" };
    const [covered] = await tx
      .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId })
      .from(checkoutBookingsOfEitherPurpose)
      .where(
        and(
          eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
          eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id),
          eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
        ),
      )
      .limit(1);
    if (!covered) return { status: "not_on_checkout" };

    // Re-read under both locks.
    await lockSeatsInOrder(tx, [bookingId]);
    const [intent] = await tx.select().from(paymentOperationIntents).where(heldNow).for("update");
    if (!intent || intent.amountCents === null || intent.checkoutId !== checkout.id) {
      return { status: "not_found" };
    }
    const [payment] = await tx
      .select()
      .from(bookingPayments)
      .where(
        and(
          eq(bookingPayments.shopId, shopId),
          eq(bookingPayments.bookingId, bookingId),
          eq(bookingPayments.providerRef, checkout.stripeSessionId),
          inArray(bookingPayments.status, [...capturedPaymentStatuses]),
        ),
      )
      .limit(1);
    const manualHeldCents = payment?.manualHeldCents ?? 0;
    const heldCents = Math.max(0, (payment?.amountCents ?? 0) - manualHeldCents);
    if (!payment || heldCents <= 0) return { status: "nothing_held" };

    const taken = Math.min(heldCents, intent.amountCents);
    const kept = heldCents - taken;
    await setBookingPayment(tx, {
      shopId,
      bookingId,
      // The shape a one-seat dashboard refund writes: a partial leaves what the
      // shop still holds and stays `partly_refunded`.
      status: kept + manualHeldCents > 0 ? "partly_refunded" : "refunded",
      amountCents: kept + manualHeldCents,
      manualHeldCents,
      method: payment.method,
      currency: payment.currency,
      provider: payment.provider === "mixed" ? "mixed" : "stripe",
      providerRef: checkout.stripeSessionId,
      operation: "stripe_dashboard_refund",
    });

    const remainingCents = intent.amountCents - taken;
    await tx
      .update(paymentOperationIntents)
      .set(
        remainingCents > 0
          ? { amountCents: remainingCents }
          : { amountCents: 0, status: "succeeded", resolvedAt: nowDate() },
      )
      .where(eq(paymentOperationIntents.id, intent.id));

    await recordShopActivityWithin(tx, {
      shopId,
      actorPersonId: input.actorPersonId,
      write: { code: "dashboard_refund_matched", bookingId },
    });
    return { status: "attributed", remainingCents };
  });
}
