import { and, eq, type SQL, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { fareTakenByCheckouts } from "@/db/money/checkout-shares";
import { undrawnSettlementHold } from "@/db/money/payment-operations";
import { asBoolean, asInteger } from "@/db/platform/sql-values";
import type { BookingPayment } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  courses,
  includingDeleted,
  orderLineItems,
  orders,
  paymentOperationIntents,
  tripsWithDeleted,
} from "@/db/schema";
import { seatListPriceCents } from "@/lib/money/deposits";

const FARE_LINE_KINDS: SQL = sql.raw("('trip_fee', 'course_fee', 'e_learning_fee')");

const FARE_OR_DEPOSIT_LINE_KINDS: SQL = sql.raw(
  "('trip_fee', 'course_fee', 'e_learning_fee', 'deposit')",
);

export const fareInvoiceOpen =
  sql`exists (select 1 from ${orders} where ${orders.shopId} = ${bookings.shopId} and ${orders.bookingId} = ${bookings.id} and ${orders.status} = 'open' and exists (select 1 from ${orderLineItems} where ${orderLineItems.orderId} = ${orders.id} and ${orderLineItems.kind} in ${FARE_LINE_KINDS}))`.mapWith(
    asBoolean,
  );

const fareLinesOfOrder = sql`(select coalesce(sum(${orderLineItems.quantity} * ${orderLineItems.unitAmountCents}), 0) from ${orderLineItems} where ${orderLineItems.shopId} = ${orders.shopId} and ${orderLineItems.orderId} = ${orders.id} and ${orderLineItems.kind} in ${FARE_OR_DEPOSIT_LINE_KINDS})`;

const fareFromInvoices = sql`(select sum(greatest(0, ${fareLinesOfOrder} - ${orders.refundedCents})) from ${orders} where ${orders.shopId} = ${bookings.shopId} and ${orders.bookingId} = ${bookings.id} and ${orders.status} in ('paid', 'partly_refunded') and not exists (select 1 from ${paymentOperationIntents} where ${paymentOperationIntents.shopId} = ${orders.shopId} and ${paymentOperationIntents.orderId} = ${orders.id} and ${undrawnSettlementHold()}))`;

const fareFromReceiptsCents = (landingSessionId?: string | null) => {
  const checkouts = fareTakenByCheckouts(landingSessionId);
  return sql`(case when ${checkouts} is null and ${fareFromInvoices} is null then null else coalesce(${checkouts}, 0) + coalesce(${fareFromInvoices}, 0) end)::int`
    .mapWith(asInteger)
    .nullable();
};

export const fareHeldCents =
  sql`(case when ${bookingPayments.provider} is null then ${bookingPayments.amountCents} + coalesce(${fareFromReceiptsCents()}, 0) else ${bookingPayments.manualHeldCents} + ${fareFromReceiptsCents()} end)`
    .mapWith(asInteger)
    .nullable();

export const paidTowardFareCents = sql`coalesce(${fareHeldCents}, ${bookingPayments.amountCents})`
  .mapWith(asInteger)
  .nullable();

type SeatMoney = Pick<BookingPayment, "status" | "provider" | "amountCents" | "manualHeldCents">;

function handHeldCents(seat: SeatMoney | null): number | null {
  if (!seat || seat.status === "unpaid") return 0;
  return seat.provider === null ? seat.amountCents : seat.manualHeldCents;
}

export async function seatFareCovered(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    seat: SeatMoney | null;
    landingSessionId?: string | null;
  },
): Promise<boolean | null> {
  const byHandCents = handHeldCents(input.seat);
  if (byHandCents === null) return null;
  const [row] = await db
    .select({
      trip: tripsWithDeleted,
      course: courses,
      participantType: bookings.participantType,
      receiptsCents: fareFromReceiptsCents(input.landingSessionId),
    })
    .from(bookings)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
    )
    .leftJoin(
      courses,
      and(eq(courses.id, tripsWithDeleted.courseId), eq(courses.shopId, bookings.shopId)),
    )
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
  const listCents = row ? seatListPriceCents(row.trip, row.course, row.participantType) : null;
  if (!row || listCents === null) return null;
  return byHandCents + (row.receiptsCents ?? 0) >= listCents;
}
