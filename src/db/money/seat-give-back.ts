import type { AppTransaction, DbExecutor } from "@/db/client";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { heldOnSeat } from "@/db/money/seat-sources";
import type { BookingPayment, PaymentEventOperation } from "@/db/schema";
import { type ReceiptSource, receiptId, totalCents } from "@/lib/money/seat-source";

export function providerOfMoneyHeld(
  seat: Pick<BookingPayment, "provider">,
  manualHeldCents: number,
): string | null {
  if (manualHeldCents > 0) return "mixed";
  return seat.provider === "mixed" ? "stripe" : seat.provider;
}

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
  const { manualHeldCents, currency } = seat;
  await setSeatSource(tx, {
    source: { from, gaveBack: cents },
    shopId,
    bookingId,
    status: keptCents > 0 ? "partly_refunded" : "refunded",
    amountCents: keptCents,
    manualHeldCents,
    method: manualHeldCents > 0 ? seat.method : null,
    currency,
    provider: providerOfMoneyHeld(pointsAt ?? seat, manualHeldCents),
    providerRef: pointsAt ? pointsAt.providerRef : seat.providerRef,
    note,
    operation,
  });
  return true;
}
