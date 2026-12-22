import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction } from "@/db/client";
import { recordShopActivityWithin } from "@/db/day/shop-activity";
import {
  cancelledSeatHoldWithMoney,
  drawDownCancelledSeatHold,
  heldUnattributedRefund,
} from "@/db/money/payment-operations";
import { setBookingPayment } from "@/db/money/payments";
import type { PaymentOperationIntent } from "@/db/schema";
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
 * to pick the seat, live or canceled; no automatic refund of those seats runs until it is matched. Money never moves
 * from here: Stripe already moved it.
 */

type UnattributedRefundSeat = {
  bookingId: string;
  diverName: string;
  /** What this seat still holds from the checkout's payment. */
  heldCents: number;
};

type CancelledSeatHold = { holdId: string; diverName: string; heldCents: number };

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
  cancelledSeats: CancelledSeatHold[];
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

  const holdRows = await db
    .select({
      checkoutId: paymentOperationIntents.checkoutId,
      holdId: paymentOperationIntents.id,
      diverName: peopleWithRemoved.fullName,
      heldCents: sql<number>`coalesce(${paymentOperationIntents.amountCents}, 0)`,
    })
    .from(paymentOperationIntents)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, paymentOperationIntents.bookingId),
        eq(bookings.shopId, paymentOperationIntents.shopId),
      ),
    )
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        inArray(paymentOperationIntents.checkoutId, checkoutIds),
        cancelledSeatHoldWithMoney(),
        gt(paymentOperationIntents.amountCents, 0),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName), asc(paymentOperationIntents.id));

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
    cancelledSeats: holdRows
      .filter((hold) => hold.checkoutId === row.checkoutId)
      .map(({ holdId, diverName, heldCents }) => ({ holdId, diverName, heldCents })),
  }));
}

/** `not_found` covers an already fully matched refund, so a second tap never refunds a seat twice. */
export type AttributeUnattributedRefundOutcome =
  | { status: "attributed"; remainingCents: number }
  | { status: "not_found" | "not_on_checkout" | "nothing_held" };

type HeldRefund = PaymentOperationIntent & { amountCents: number };

/**
 * The seat's lock, then the held row's, so a double tap spends the amount once. The caller
 * authorizes: owner or manager, behind the money step-up.
 */
export async function attributeUnattributedRefund(
  db: AppDb,
  input: {
    shopId: string;
    intentId: string;
    actorPersonId: string;
    target: { bookingId: string } | { holdId: string };
  },
): Promise<AttributeUnattributedRefundOutcome> {
  const { shopId, intentId, target } = input;
  const targetId = "holdId" in target ? target.holdId : target.bookingId;
  if (!isUuid(shopId) || !isUuid(intentId) || !isUuid(targetId)) return { status: "not_found" };

  return db.transaction(async (tx): Promise<AttributeUnattributedRefundOutcome> => {
    const heldNow = and(
      eq(paymentOperationIntents.id, intentId),
      eq(paymentOperationIntents.shopId, shopId),
      eq(paymentOperationIntents.status, "started"),
      heldUnattributedRefund(),
      gt(paymentOperationIntents.amountCents, 0),
    );
    const [parked] = await tx
      .select({ checkoutId: paymentOperationIntents.checkoutId })
      .from(paymentOperationIntents)
      .where(heldNow)
      .limit(1);
    if (!parked?.checkoutId) return { status: "not_found" };

    const [checkout] = await tx
      .select()
      .from(fareCheckouts)
      .where(and(eq(fareCheckouts.id, parked.checkoutId), eq(fareCheckouts.shopId, shopId)))
      .limit(1);
    if (!checkout) return { status: "not_found" };
    const bookingId = await coveredBooking(tx, shopId, checkout.id, target);
    if (!bookingId) return { status: "not_on_checkout" };

    await lockSeatsInOrder(tx, [bookingId]);
    const [intent] = await tx.select().from(paymentOperationIntents).where(heldNow).for("update");
    if (!intent || intent.amountCents === null || intent.checkoutId !== checkout.id) {
      return { status: "not_found" };
    }
    const refund: HeldRefund = { ...intent, amountCents: intent.amountCents };
    const takenCents =
      "holdId" in target
        ? await takeFromCancelledSeatHold(tx, shopId, target.holdId, refund)
        : await takeFromSeat(tx, shopId, bookingId, checkout.stripeSessionId, refund);
    if (takenCents === null) return { status: "nothing_held" };

    const remainingCents = refund.amountCents - takenCents;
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

async function coveredBooking(
  tx: AppTransaction,
  shopId: string,
  checkoutId: string,
  target: { bookingId: string } | { holdId: string },
): Promise<string | null | undefined> {
  if ("holdId" in target) {
    const [hold] = await tx
      .select({ bookingId: paymentOperationIntents.bookingId })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.id, target.holdId),
          eq(paymentOperationIntents.shopId, shopId),
          eq(paymentOperationIntents.checkoutId, checkoutId),
        ),
      );
    return hold?.bookingId;
  }
  const [covered] = await tx
    .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, target.bookingId),
      ),
    );
  return covered?.bookingId;
}

async function takeFromCancelledSeatHold(
  tx: AppTransaction,
  shopId: string,
  holdId: string,
  refund: HeldRefund,
): Promise<number | null> {
  const [hold] = await tx
    .select({ amountCents: paymentOperationIntents.amountCents })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.id, holdId),
        eq(paymentOperationIntents.shopId, shopId),
        cancelledSeatHoldWithMoney(),
      ),
    )
    .for("update");
  if (!hold?.amountCents) return null;
  const takenCents = Math.min(hold.amountCents, refund.amountCents);
  await drawDownCancelledSeatHold(
    tx,
    shopId,
    { id: holdId, amountCents: hold.amountCents },
    takenCents,
  );
  return takenCents;
}

async function takeFromSeat(
  tx: AppTransaction,
  shopId: string,
  bookingId: string,
  stripeSessionId: string,
  refund: HeldRefund,
): Promise<number | null> {
  const [payment] = await tx
    .select({
      manualHeldCents: bookingPayments.manualHeldCents,
      heldCents: sql<number>`${bookingPayments.amountCents} - ${bookingPayments.manualHeldCents}`,
      method: bookingPayments.method,
      currency: bookingPayments.currency,
      provider: bookingPayments.provider,
    })
    .from(bookingPayments)
    .where(
      and(
        eq(bookingPayments.shopId, shopId),
        eq(bookingPayments.bookingId, bookingId),
        eq(bookingPayments.providerRef, stripeSessionId),
        inArray(bookingPayments.status, [...capturedPaymentStatuses]),
        gt(bookingPayments.amountCents, bookingPayments.manualHeldCents),
      ),
    );
  if (!payment) return null;

  const { heldCents, manualHeldCents } = payment;
  const takenCents = Math.min(heldCents, refund.amountCents);
  const keptCents = heldCents - takenCents + manualHeldCents;
  await setBookingPayment(tx, {
    shopId,
    bookingId,
    // The shape a one-seat dashboard refund writes: a partial leaves what the
    // shop still holds and stays `partly_refunded`.
    status: keptCents > 0 ? "partly_refunded" : "refunded",
    amountCents: keptCents,
    manualHeldCents,
    method: payment.method,
    currency: payment.currency,
    provider: payment.provider === "mixed" ? "mixed" : "stripe",
    providerRef: stripeSessionId,
    operation: "stripe_dashboard_refund",
  });
  return takenCents;
}
