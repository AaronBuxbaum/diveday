import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import type { PaymentEventOperation, PaymentStatus } from "@/db/schema";
import { bookingPaymentEvents, bookings } from "@/db/schema";
import { centsOrZero } from "@/lib/money/cents";
import {
  handedBackBy,
  handTakings,
  heldBySeatSource,
  type ReceiptSource,
  returnedCents,
  type SeatSourceChange,
  type SeatSourceEntry,
  type SeatSourceLine,
  seatAmountCents,
  sourceId,
  sourceLine,
} from "@/lib/money/seat-source";

type Seat = { shopId: string; bookingId: string };

const lineColumns = {
  sourceKind: bookingPaymentEvents.sourceKind,
  checkoutId: bookingPaymentEvents.checkoutId,
  orderId: bookingPaymentEvents.orderId,
  sourceHeldCents: bookingPaymentEvents.sourceHeldCents,
};

type SeatEntry = SeatSourceEntry & {
  bookingId: string;
  status: PaymentStatus;
  operation: PaymentEventOperation;
  amountCents: number | null;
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
      operation: bookingPaymentEvents.operation,
      amountCents: bookingPaymentEvents.amountCents,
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

export const seatHoldsMoneyFrom = (receiptId: AnyPgColumn) =>
  sql`coalesce((select line.source_held_cents > 0 from booking_payment_events line where line.shop_id = ${bookings.shopId} and line.booking_id = ${bookings.id} and (line.source_kind = 'decision' or ${receiptId} in (line.checkout_id, line.order_id)) order by line.occurred_at desc, line.seq desc limit 1), false)`;

export async function handMoneyTakenBetween(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
  startUtc: Date,
  endUtc: Date,
): Promise<Map<string, number>> {
  const entries = await entriesBySeat(db, shopId, bookingIds);
  return new Map(
    [...entries].map(([bookingId, newest]) => [
      bookingId,
      handTakings(newest)
        .filter(({ takenAt }) => takenAt >= startUtc && takenAt < endUtc)
        .reduce((sum, { cents }) => sum + cents, 0),
    ]),
  );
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
  return handedBackBy(await seatEntriesNewestFirst(db, { shopId, bookingId }), from, reopenedAt);
}

export async function returnedOnSeats(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, number>> {
  const entries = await entriesBySeat(db, shopId, bookingIds);
  return new Map([...entries].map(([bookingId, newest]) => [bookingId, returnedCents(newest)]));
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

export async function seatAfter(
  db: DbExecutor,
  seat: Seat,
  change: SeatSourceChange,
  status: PaymentStatus,
): Promise<{
  line: SeatSourceLine;
  moved: boolean;
  amountCents: number | null;
  handHeldCents: number;
}> {
  const entries = await seatEntriesNewestFirst(db, seat);
  const before = heldBySeatSource(entries).get(sourceId(change.from)) ?? 0;
  const line = sourceLine(change, status, before);
  const after = [line, ...entries] as const;
  return {
    line,
    moved: centsOrZero(line.sourceHeldCents) !== before,
    amountCents: seatAmountCents(after, status),
    handHeldCents: heldBySeatSource(after).get("hand") ?? 0,
  };
}
