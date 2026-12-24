import { and, asc, eq, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import { countRefundToSeat, shareNotReturnedToSeat } from "@/db/money/checkout-shares";
import { spendParkedRefund } from "@/db/money/parked-refunds";
import { cameBackToNoSeatYet } from "@/db/money/payment-operations";
import { heldOnSeats } from "@/db/money/seat-sources";
import { asInteger } from "@/db/platform/sql-values";
import { paymentOperationIntents } from "@/db/schema";

type CheckoutOnSeats = { id: string; shopId: string; bookingIds: readonly string[] };

type RepeatedRefund =
  | "nothing_came_back"
  | "taken_from_what_came_back"
  | "may_be_another_seats_money";

export async function takeRepeatedRefund(
  tx: AppTransaction,
  checkout: CheckoutOnSeats,
  refundCents: number,
  left: "nothing_on_the_charge" | "nothing_on_a_seat" | "seats_hold_money",
): Promise<RepeatedRefund> {
  const cameBack = await cameBackToNoSeat(tx, checkout);
  if (cameBack.length === 0) return "nothing_came_back";
  const same = cameBack.find((failed) => failed.amountCents === refundCents);
  if (left === "seats_hold_money" && !same) return "may_be_another_seats_money";
  if (left === "nothing_on_the_charge") {
    await spendWhatCameBack(tx, checkout, cameBack, Number.POSITIVE_INFINITY);
    return "nothing_came_back";
  }
  await spendWhatCameBack(tx, checkout, same ? [same] : cameBack, refundCents);
  return "taken_from_what_came_back";
}

export async function takeOffWhatCameBack(
  tx: AppTransaction,
  checkout: CheckoutOnSeats,
  refundCents: number,
): Promise<number> {
  return spendWhatCameBack(tx, checkout, await cameBackToNoSeat(tx, checkout), refundCents);
}

async function spendWhatCameBack(
  tx: AppTransaction,
  checkout: CheckoutOnSeats,
  cameBack: readonly { id: string; amountCents: number }[],
  refundCents: number,
): Promise<number> {
  let owedCents = refundCents;
  let takenCents = 0;
  for (const failed of cameBack) {
    const cents = Math.min(failed.amountCents, owedCents);
    if (cents === 0) break;
    await spendParkedRefund(tx, checkout.shopId, failed, cents);
    owedCents -= cents;
    takenCents += cents;
  }
  await countAgainOnRefundedSeats(tx, checkout, takenCents);
  return takenCents;
}

async function cameBackToNoSeat(tx: AppTransaction, { shopId, id }: CheckoutOnSeats) {
  return tx
    .select({
      id: paymentOperationIntents.id,
      amountCents: sql`coalesce(${paymentOperationIntents.amountCents}, 0)`.mapWith(asInteger),
    })
    .from(paymentOperationIntents)
    .where(
      and(
        eq(paymentOperationIntents.shopId, shopId),
        eq(paymentOperationIntents.checkoutId, id),
        cameBackToNoSeatYet(),
      ),
    )
    .orderBy(asc(paymentOperationIntents.startedAt), asc(paymentOperationIntents.amountCents))
    .for("update");
}

async function countAgainOnRefundedSeats(
  tx: AppTransaction,
  { id, shopId, bookingIds }: CheckoutOnSeats,
  refundCents: number,
): Promise<void> {
  const held = await heldOnSeats(tx, shopId, bookingIds);
  let uncountedCents = refundCents;
  for (const bookingId of bookingIds) {
    const heldCents = held.get(bookingId)?.get(id);
    if (heldCents === undefined) continue;
    const seat = { shopId, bookingId, checkoutId: id };
    const shareCents = await shareNotReturnedToSeat(tx, seat);
    const cents = Math.min(uncountedCents, Math.max(0, shareCents - heldCents));
    if (cents > 0) await countRefundToSeat(tx, seat, cents);
    uncountedCents -= cents;
  }
}
