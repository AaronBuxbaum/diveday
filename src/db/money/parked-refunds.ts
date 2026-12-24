import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { countRefundToSeat, heldForSeatByCheckout } from "@/db/money/checkout-shares";
import { heldUnattributedRefund } from "@/db/money/payment-operations";
import { setSeatSource } from "@/db/money/payments";
import {
  seatHeldFromCheckout,
  sourcesThatPaidSeat,
  stripeHeldAfterRefund,
} from "@/db/money/seat-checkouts";
import { asInteger } from "@/db/platform/sql-values";
import { paymentOperationIntents } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";

type Seat = { shopId: string; bookingId: string };
type ParkedRefund = { id: string; amountCents: number };

export async function takeParkedRefundOffSeat(
  tx: DbExecutor,
  { shopId, bookingId }: Seat,
  checkout: { id: string; stripeSessionId: string },
  refund: ParkedRefund,
): Promise<number | null> {
  const held = await seatHeldFromCheckout(tx, shopId, bookingId, checkout);
  if (!held || held.heldCents === 0) return null;

  const { seat: payment, heldCents } = held;
  const { manualHeldCents } = payment;
  const takenCents = Math.min(heldCents, refund.amountCents);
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

async function parkedAgainst(tx: DbExecutor, shopId: string, checkoutId: string) {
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

/** Under the seat's lock: a checkout with nothing left holds nothing for any seat (ADR 20261009-stripe-reversals-reach-diveday). */
export async function matchRefundsThatEmptiedCheckouts(
  tx: DbExecutor,
  { shopId, bookingId }: Seat,
): Promise<void> {
  const seat = { shopId, bookingId };
  const { checkouts } = await sourcesThatPaidSeat(tx, shopId, bookingId);
  for (const checkout of checkouts) {
    if ((await heldForSeatByCheckout(tx, { ...seat, checkoutId: checkout.id })) > 0) continue;
    for (const refund of await parkedAgainst(tx, shopId, checkout.id)) {
      const takenCents = await takeParkedRefundOffSeat(tx, seat, checkout, refund);
      if (takenCents !== null) await spendParkedRefund(tx, shopId, refund, takenCents);
    }
  }
}
