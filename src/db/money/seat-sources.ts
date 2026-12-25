import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import type { PaymentStatus } from "@/db/schema";
import { bookingPaymentEvents, bookings } from "@/db/schema";
import {
  handedBackAt,
  heldBySeatSource,
  lineWithoutReceipt,
  namesReceipt,
  type ReceiptSource,
  receiptColumns,
  receiptHeldCents,
  type SeatSourceChange,
  type SeatSourceEntry,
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

type SeatEntry = SeatSourceEntry & {
  bookingId: string;
  status: PaymentStatus;
  occurredAt: Date;
};

async function entriesBySeat(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, SeatEntry[]>> {
  const newestFirst = await db
    .select({
      ...lineColumns,
      bookingId: bookingPaymentEvents.bookingId,
      status: bookingPaymentEvents.status,
      occurredAt: bookingPaymentEvents.occurredAt,
    })
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        inArray(bookingPaymentEvents.bookingId, [...bookingIds]),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq));
  return Map.groupBy(newestFirst, (entry) => entry.bookingId);
}

export async function seatEntriesNewestFirst(
  db: DbExecutor,
  { shopId, bookingId }: Seat,
): Promise<SeatEntry[]> {
  return (await entriesBySeat(db, shopId, [bookingId])).get(bookingId) ?? [];
}

export async function handedBackBeforeReopening(
  db: DbExecutor,
  { shopId, bookingId }: Seat,
  from: ReceiptSource,
): Promise<boolean> {
  const [seat] = await db
    .select({ reopenedAt: bookings.seatReopenedAt })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)));
  const reopenedAt = seat?.reopenedAt;
  if (!reopenedAt) return false;
  const returnedAt = handedBackAt(await seatEntriesNewestFirst(db, { shopId, bookingId }), from);
  return returnedAt !== null && returnedAt <= reopenedAt;
}

export async function heldOnSeats(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, Map<string, number>>> {
  const entries = await entriesBySeat(db, shopId, bookingIds);
  return new Map([...entries].map(([bookingId, newest]) => [bookingId, heldBySeatSource(newest)]));
}

export async function heldOnSeat(db: DbExecutor, seat: Seat): Promise<Map<string, number>> {
  return heldBySeatSource(await seatEntriesNewestFirst(db, seat));
}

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
    seatCents: seatHeldCents([line, ...(await seatEntriesNewestFirst(db, seat))]),
  };
}
