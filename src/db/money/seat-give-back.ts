import type { AppTransaction, DbExecutor } from "@/db/client";
import { diveCoveringTheDay } from "@/db/money/dive-packages";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { heldOnSeat } from "@/db/money/seat-sources";
import type { PaymentEventOperation } from "@/db/schema";
import { type ReceiptSource, receiptId, totalCents } from "@/lib/money/seat-source";

type RefundOffSeat = {
  shopId: string;
  bookingId: string;
  from: ReceiptSource;
  cents: number;
  operation: PaymentEventOperation;
  note?: string;
  pointsAt?: { provider: "stripe"; providerRef: string | null };
};

export async function takeRefundOffSeat(
  tx: AppTransaction | DbExecutor,
  { shopId, bookingId, from, cents, operation, note, pointsAt }: RefundOffSeat,
): Promise<boolean> {
  const seat = await getBookingPayment(tx, shopId, bookingId);
  const held = await heldOnSeat(tx, { shopId, bookingId });
  const heldCents = held.get(receiptId(from)) ?? 0;
  if (!seat || heldCents === 0) return false;
  const keptCents = totalCents(held) - Math.min(heldCents, cents);
  const dive = keptCents > 0 ? null : await diveCoveringTheDay(tx, shopId, bookingId);
  const paidBy = dive ? { provider: "dive_package", providerRef: dive } : (pointsAt ?? seat);
  const leftWithoutMoney = dive ? "paid" : "refunded";
  await setSeatSource(tx, {
    source: { from, gaveBack: cents },
    shopId,
    bookingId,
    status: keptCents > 0 ? "partly_refunded" : leftWithoutMoney,
    method: seat.handHeldCents > 0 ? seat.method : null,
    currency: seat.currency,
    provider: paidBy.provider,
    providerRef: paidBy.providerRef,
    note,
    operation,
  });
  return true;
}
