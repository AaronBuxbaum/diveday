import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction } from "@/db/client";
import { recordShopActivityWithin } from "@/db/day/shop-activity";
import { spendParkedRefund, takeParkedRefundOffSeat } from "@/db/money/parked-refunds";
import {
  cameBackToNoSeatYet,
  cancelledSeatHoldWithMoney,
  drawDownCancelledSeatHold,
  heldUnattributedRefund,
} from "@/db/money/payment-operations";
import { takeOffWhatCameBack } from "@/db/money/refunds";
import { seatsHeldFromCheckouts } from "@/db/money/seat-checkouts";
import { asInteger } from "@/db/platform/sql-values";
import type { PaymentOperationIntent } from "@/db/schema";
import { fareCheckouts } from "@/db/schema";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  includingDeleted,
  includingRemoved,
  paymentOperationIntents,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { isUuid } from "@/lib/platform/uuid";

/**
 * A partial dashboard refund names an amount, never a seat, so on a party checkout it waits here for staff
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
  cameBackCents: number;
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
      stripeSessionId: fareCheckouts.stripeSessionId,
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
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        inArray(checkoutBookingsOfEitherPurpose.checkoutId, checkoutIds),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName), asc(bookings.id));

  const holdRows = await db
    .select({
      checkoutId: paymentOperationIntents.checkoutId,
      holdId: paymentOperationIntents.id,
      diverName: peopleWithRemoved.fullName,
      heldCents: sql`coalesce(${paymentOperationIntents.amountCents}, 0)`.mapWith(asInteger),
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

  const cameBack = await cameBackPerCheckout(db, shopId, checkoutIds);

  const sessionOf = new Map(held.map((row) => [row.checkoutId, row.stripeSessionId]));
  const seatsHeld = await seatsHeldFromCheckouts(
    db,
    shopId,
    seatRows.map(({ bookingId, checkoutId }) => ({
      bookingId,
      // mutation-ok: the ids came from `held`, so each has its session
      checkout: { id: checkoutId, stripeSessionId: sessionOf.get(checkoutId) ?? "" },
    })),
  );
  const holdingSeats = seatRows.flatMap(({ bookingId, diverName, checkoutId }, index) => {
    const heldCents = seatsHeld[index]?.heldCents ?? 0; // mutation-ok: both sides of the fallback are 0, so ?? and || agree
    return heldCents > 0 ? [{ checkoutId, seat: { bookingId, diverName, heldCents } }] : [];
  });

  const refunds: UnattributedRefund[] = [];
  for (const row of held)
    refunds.push({
      intentId: row.intentId,
      checkoutId: row.checkoutId,
      amountCents: row.amountCents ?? 0,
      currency: row.currency,
      chargeId: row.chargeId,
      refundedAt: row.refundedAt,
      tripId: row.tripId,
      tripTitle: row.tripTitle,
      tripStartsAt: row.tripStartsAt,
      seats: holdingSeats
        .filter((holding) => holding.checkoutId === row.checkoutId)
        .map((holding) => holding.seat),
      cancelledSeats: holdRows
        .filter((hold) => hold.checkoutId === row.checkoutId)
        .map(({ holdId, diverName, heldCents }) => ({ holdId, diverName, heldCents })),
      cameBackCents: cameBack
        .filter((back) => back.checkoutId === row.checkoutId)
        .reduce((sum, back) => sum + back.cents, 0),
    });
  return refunds;
}

/** `not_found` covers an already fully matched refund, so a second tap never refunds a seat twice. */
export type AttributeUnattributedRefundOutcome =
  | { status: "attributed"; remainingCents: number }
  | { status: "not_found" | "not_on_checkout" | "nothing_held" };

async function cameBackPerCheckout(db: AppDb, shopId: string, checkoutIds: string[]) {
  return db
    .select({
      checkoutId: paymentOperationIntents.checkoutId,
      cents: sql`sum(${paymentOperationIntents.amountCents})`.mapWith(asInteger),
    })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        inArray(paymentOperationIntents.checkoutId, checkoutIds),
        cameBackToNoSeatYet(),
      ),
    )
    .groupBy(paymentOperationIntents.checkoutId);
}

type SeatTarget = { bookingId: string } | { holdId: string };
export type RefundTarget = SeatTarget | "failed_refund";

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
    target: RefundTarget;
  },
): Promise<AttributeUnattributedRefundOutcome> {
  const { shopId, intentId, target } = input;
  if (!isUuid(shopId) || !isUuid(intentId) || !namesARow(target)) return { status: "not_found" };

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
    const bookingIds = await seatsAnswering(tx, shopId, checkout.id, target);
    const [bookingId] = bookingIds;
    if (!bookingId) return { status: "not_on_checkout" };

    await lockSeatsInOrder(tx, bookingIds);
    const [intent] = await tx.select().from(paymentOperationIntents).where(heldNow).for("update");
    if (!intent || intent.amountCents === null || intent.checkoutId !== checkout.id) {
      return { status: "not_found" };
    }
    const refund: HeldRefund = { ...intent, amountCents: intent.amountCents };
    if (target === "failed_refund") {
      const covered = { id: checkout.id, shopId, bookingIds };
      const takenCents = await takeOffWhatCameBack(tx, covered, refund.amountCents);
      if (takenCents === 0) return { status: "nothing_held" };
      await tx
        .update(paymentOperationIntents)
        .set({ markedHandledByPersonId: input.actorPersonId })
        .where(heldNow);
      const remainingCents = await spendParkedRefund(tx, shopId, refund, takenCents);
      return { status: "attributed", remainingCents };
    }
    const takenCents =
      "holdId" in target
        ? await takeFromCancelledSeatHold(tx, shopId, target.holdId, refund)
        : await takeParkedRefundOffSeat(tx, { shopId, bookingId }, checkout, refund);
    if (takenCents === null) return { status: "nothing_held" };

    const remainingCents = await spendParkedRefund(tx, shopId, refund, takenCents);

    await recordShopActivityWithin(tx, {
      shopId,
      actorPersonId: input.actorPersonId,
      write: { code: "dashboard_refund_matched", bookingId },
    });
    return { status: "attributed", remainingCents };
  });
}

function namesARow(target: RefundTarget): boolean {
  if (target === "failed_refund") return true;
  return isUuid("holdId" in target ? target.holdId : target.bookingId);
}

async function seatsAnswering(
  tx: AppTransaction,
  shopId: string,
  checkoutId: string,
  target: RefundTarget,
): Promise<string[]> {
  if (target !== "failed_refund") {
    const bookingId = await coveredBooking(tx, shopId, checkoutId, target);
    return [bookingId].filter((id) => typeof id === "string");
  }
  const covered = await tx
    .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId),
      ),
    );
  return covered.map((seat) => seat.bookingId);
}

async function coveredBooking(
  tx: AppTransaction,
  shopId: string,
  checkoutId: string,
  target: SeatTarget,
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
