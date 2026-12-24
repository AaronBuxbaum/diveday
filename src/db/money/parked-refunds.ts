import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { countRefundToSeat } from "@/db/money/checkout-shares";
import { drawDownCancelledSeatHold, heldUnattributedRefund } from "@/db/money/payment-operations";
import { setSeatSource } from "@/db/money/payments";
import { seatHeldFromCheckout, stripeHeldAfterRefund } from "@/db/money/seat-checkouts";
import { asInteger } from "@/db/platform/sql-values";
import { paymentOperationIntents } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";

type Seat = { shopId: string; bookingId: string };
type ParkedRefund = { id: string; amountCents: number };

export function takeParkedRefundOffSeat(
  tx: DbExecutor,
  seat: Seat,
  checkout: { id: string; stripeSessionId: string },
  refund: ParkedRefund,
): Promise<number | null> {
  return takeOffSeat(tx, seat, checkout, (heldCents) => Math.min(heldCents, refund.amountCents));
}

async function takeOffSeat(
  tx: DbExecutor,
  { shopId, bookingId }: Seat,
  checkout: { id: string; stripeSessionId: string },
  takenOf: (heldCents: number) => number,
): Promise<number | null> {
  const held = await seatHeldFromCheckout(tx, shopId, bookingId, checkout);
  if (!held || held.heldCents === 0) return null;

  const { seat: payment, heldCents } = held;
  const { manualHeldCents } = payment;
  const takenCents = takenOf(heldCents);
  const keptCents =
    manualHeldCents + (await stripeHeldAfterRefund(tx, shopId, payment, checkout.id, takenCents));
  await setSeatSource(tx, {
    source: { from: { checkoutId: checkout.id }, gaveBack: takenCents },
    shopId,
    bookingId,
    status: keptCents > 0 ? "partly_refunded" : "refunded",
    amountCents: keptCents,
    manualHeldCents,
    method: payment.method,
    currency: payment.currency,
    provider: payment.provider,
    providerRef: payment.providerRef,
    operation: "stripe_dashboard_refund",
  });
  await countRefundToSeat(tx, { shopId, bookingId, checkoutId: checkout.id }, takenCents);
  return takenCents;
}

export async function spendParkedRefund(
  tx: DbExecutor,
  shopId: string,
  refund: ParkedRefund,
  takenCents: number,
): Promise<number> {
  const remainingCents = refund.amountCents - takenCents;
  await tx
    .update(paymentOperationIntents)
    .set(
      remainingCents > 0
        ? { amountCents: remainingCents }
        : { amountCents: 0, status: "succeeded", resolvedAt: nowDate() },
    )
    .where(
      and(eq(paymentOperationIntents.shopId, shopId), eq(paymentOperationIntents.id, refund.id)),
    );
  return remainingCents;
}

async function parkedAgainst(
  tx: DbExecutor,
  shopId: string,
  checkoutId: string,
): Promise<ParkedRefund[]> {
  return tx
    .select({
      id: paymentOperationIntents.id,
      amountCents: sql`coalesce(${paymentOperationIntents.amountCents}, 0)`.mapWith(asInteger),
    })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        eq(paymentOperationIntents.checkoutId, checkoutId),
        eq(paymentOperationIntents.status, "started"),
        heldUnattributedRefund(),
        gt(paymentOperationIntents.amountCents, 0),
      ),
    )
    .orderBy(asc(paymentOperationIntents.startedAt), asc(paymentOperationIntents.amountCents))
    .for("update");
}

/**
 * Under the seats' and the checkout's locks: a checkout with nothing left holds nothing for any seat
 * (ADR 20261009-stripe-reversals-reach-diveday). False when one seat or none is left to answer for it.
 */
export async function giveBackEmptiedCheckout(
  tx: DbExecutor,
  shopId: string,
  checkout: { id: string; stripeSessionId: string },
  seats: readonly { bookingId: string }[],
  cancelledSeatHolds: readonly { id: string; amountCents: number }[],
): Promise<boolean> {
  const parked = await parkedAgainst(tx, shopId, checkout.id);
  if (seats.length < 2 && cancelledSeatHolds.length === 0 && parked.length === 0) return false;
  const taken = new Map<string, number>();
  for (const { bookingId } of seats) {
    const cents = await takeOffSeat(tx, { shopId, bookingId }, checkout, (heldCents) => heldCents);
    if (cents !== null) taken.set(bookingId, cents);
  }
  for (const hold of cancelledSeatHolds)
    await drawDownCancelledSeatHold(tx, shopId, hold, hold.amountCents, taken);
  for (const refund of parked) await spendParkedRefund(tx, shopId, refund, refund.amountCents);
  return true;
}
