import { and, desc, eq, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookingPaymentEvents } from "@/db/schema";
import {
  lineWithoutReceipt,
  namesReceipt,
  type ReceiptSource,
  receiptColumns,
  receiptHeldCents,
  type SeatSourceChange,
  type SeatSourceLine,
  seatHeldCents,
} from "@/lib/money/seat-source";

type Seat = { shopId: string; bookingId: string };

async function heldFromReceipt(db: DbExecutor, seat: Seat, from: ReceiptSource): Promise<number> {
  const [newest] = await db
    .select({ heldCents: bookingPaymentEvents.sourceHeldCents })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, seat.shopId),
        eq(bookingPaymentEvents.bookingId, seat.bookingId),
        or(
          eq(bookingPaymentEvents.sourceKind, "decision"),
          "checkoutId" in from
            ? eq(bookingPaymentEvents.checkoutId, from.checkoutId)
            : eq(bookingPaymentEvents.orderId, from.orderId),
        ),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq))
    .limit(1);
  return newest?.heldCents ?? 0;
}

const lineColumns = {
  sourceKind: bookingPaymentEvents.sourceKind,
  checkoutId: bookingPaymentEvents.checkoutId,
  orderId: bookingPaymentEvents.orderId,
  sourceHeldCents: bookingPaymentEvents.sourceHeldCents,
};

async function seatCentsWith(db: DbExecutor, seat: Seat, line: SeatSourceLine): Promise<number> {
  const newestFirst = await db
    .select(lineColumns)
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, seat.shopId),
        eq(bookingPaymentEvents.bookingId, seat.bookingId),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq));
  return seatHeldCents([line, ...newestFirst]);
}

/** `seatCents` is the seat's sources added up, for a receipt that states what it holds. */
export async function seatSourceLine(
  db: DbExecutor,
  seat: Seat & { status: string; amountCents: number | null; manualHeldCents: number },
  change: SeatSourceChange,
): Promise<{ line: SeatSourceLine; moved: boolean; seatCents: number | null }> {
  if (!namesReceipt(change))
    return { line: lineWithoutReceipt(change.from, seat), moved: false, seatCents: null };
  const before = await heldFromReceipt(db, seat, change.from);
  const sourceHeldCents = receiptHeldCents(change, before);
  const line = { ...receiptColumns(change.from), sourceHeldCents };
  return {
    line,
    moved: sourceHeldCents !== before,
    seatCents: "holds" in change ? await seatCentsWith(db, seat, line) : null,
  };
}
