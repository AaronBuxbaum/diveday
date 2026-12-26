import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  checkoutHoldsMoneyForSeat,
  fareTakenByCheckouts,
  handedBackSince,
} from "@/db/money/checkout-shares";
import { undrawnSettlementHold } from "@/db/money/payment-operations";
import { asBoolean, asInteger } from "@/db/platform/sql-values";
import type { BookingPayment } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  courses,
  divePackageEntitlements,
  includingDeleted,
  orderLineItems,
  orders,
  paymentOperationIntents,
  tripCreditEntries,
  tripsWithDeleted,
} from "@/db/schema";
import { seatListPriceCents } from "@/lib/money/deposits";
import { orderStatusesHoldingMoney } from "@/lib/money/order-status";

const FARE_LINE_KINDS: SQL = sql.raw("('trip_fee', 'course_fee', 'e_learning_fee')");

const FARE_OR_DEPOSIT_LINE_KINDS: SQL = sql.raw(
  "('trip_fee', 'course_fee', 'e_learning_fee', 'deposit')",
);

export const fareInvoiceOpen =
  sql`exists (select 1 from ${orders} where ${orders.shopId} = ${bookings.shopId} and ${orders.bookingId} = ${bookings.id} and ${orders.status} = 'open' and exists (select 1 from ${orderLineItems} where ${orderLineItems.orderId} = ${orders.id} and ${orderLineItems.kind} in ${FARE_LINE_KINDS}))`.mapWith(
    asBoolean,
  );

const fareLinesOfOrder = sql`(select coalesce(sum(${orderLineItems.quantity} * ${orderLineItems.unitAmountCents}), 0) from ${orderLineItems} where ${orderLineItems.shopId} = ${orders.shopId} and ${orderLineItems.orderId} = ${orders.id} and ${orderLineItems.kind} in ${FARE_OR_DEPOSIT_LINE_KINDS})`;

const orderHoldsMoney = inArray(orders.status, orderStatusesHoldingMoney);

const orderWaitsForTheDesk = sql`exists (select 1 from ${paymentOperationIntents} where ${paymentOperationIntents.shopId} = ${orders.shopId} and ${paymentOperationIntents.orderId} = ${orders.id} and ${undrawnSettlementHold()})`;

const fareFromInvoices = sql`(select sum(greatest(0, ${fareLinesOfOrder} - ${orders.refundedCents})) from ${orders} where ${orders.shopId} = ${bookings.shopId} and ${orders.bookingId} = ${bookings.id} and ${orderHoldsMoney} and not ${handedBackSince(sql`${orders.id}`)} and not ${orderWaitsForTheDesk})`;

const fareFromReceiptsCents = (landingSessionId?: string | null) => {
  const checkouts = fareTakenByCheckouts(landingSessionId);
  return sql`(case when ${checkouts} is null and ${fareFromInvoices} is null then null else coalesce(${checkouts}, 0) + coalesce(${fareFromInvoices}, 0) end)::int`
    .mapWith(asInteger)
    .nullable();
};

export const fareHeldCents =
  sql`(case when ${bookingPayments.provider} is null then ${bookingPayments.amountCents} + coalesce(${fareFromReceiptsCents()}, 0) else ${bookingPayments.handHeldCents} + ${fareFromReceiptsCents()} end)`
    .mapWith(asInteger)
    .nullable();

export const paidTowardFareCents = sql`coalesce(${fareHeldCents}, ${bookingPayments.amountCents})`
  .mapWith(asInteger)
  .nullable();

const TOWARD_FARE_LINE_KINDS: SQL = sql.raw("('trip_fee', 'course_fee', 'deposit')");

const invoiceHoldsMoney = sql`${orders.shopId} = ${bookings.shopId} and ${orders.bookingId} = ${bookings.id} and ${orderHoldsMoney} and ${orders.amountPaidCents} > 0`;

const hasLineTowardFare = sql`exists (select 1 from ${orderLineItems} where ${orderLineItems.shopId} = ${orders.shopId} and ${orderLineItems.orderId} = ${orders.id} and ${orderLineItems.kind} in ${TOWARD_FARE_LINE_KINDS} and ${orderLineItems.quantity} * ${orderLineItems.unitAmountCents} > 0)`;

const extrasInvoiceHoldsMoney = sql`exists (select 1 from ${orders} where ${invoiceHoldsMoney} and not ${hasLineTowardFare})`;

const fareInvoiceHoldsMoney = sql`exists (select 1 from ${orders} where ${invoiceHoldsMoney} and ${hasLineTowardFare} and not ${handedBackSince(sql`${orders.id}`)})`;

const packageDivesCoverSeat = sql`(select count(*) from ${divePackageEntitlements} where ${divePackageEntitlements.shopId} = ${bookings.shopId} and ${divePackageEntitlements.bookingId} = ${bookings.id}) >= (select planned.planned_dives from trips planned where planned.shop_id = ${bookings.shopId} and planned.id = ${bookings.tripId})`;

const tripCreditCoversSeat = sql`exists (select 1 from ${tripCreditEntries} where ${tripCreditEntries.shopId} = ${bookings.shopId} and ${tripCreditEntries.bookingId} = ${bookings.id} and ${tripCreditEntries.kind} = 'redeem' and not exists (select 1 from trip_credit_entries restored where restored.shop_id = ${tripCreditEntries.shopId} and restored.restores_entry_id = ${tripCreditEntries.id}))`;

const staffClearedSeatWithoutMoney = sql`coalesce((select ${bookingPaymentEvents.status} in ('paid', 'deposit_paid', 'waived') and coalesce(${bookingPaymentEvents.sourceHeldCents}, 0) = 0 from ${bookingPaymentEvents} where ${bookingPaymentEvents.shopId} = ${bookings.shopId} and ${bookingPaymentEvents.bookingId} = ${bookings.id} and ${bookingPaymentEvents.operation} = 'manual_mark' order by ${bookingPaymentEvents.occurredAt} desc, ${bookingPaymentEvents.seq} desc limit 1), false)`;

const receiptsHoldOnlyExtras =
  sql`(${extrasInvoiceHoldsMoney} and not ${fareInvoiceHoldsMoney} and not ${checkoutHoldsMoneyForSeat} and not (${packageDivesCoverSeat}) and not ${tripCreditCoversSeat} and not ${staffClearedSeatWithoutMoney})`.mapWith(
    asBoolean,
  );

const BRINGS_NO_MONEY: SQL = sql.raw(
  "('refund_failed', 'order_refunded', 'cancellation_refund', 'shop_cancellation_refund', 'stripe_dashboard_refund', 'package_consumed', 'package_released', 'trip_credit_released')",
);

const PACKAGE_MOVES: SQL = sql.raw("('package_consumed', 'package_released')");

const laterMarkClearsWithoutMoney = sql`(later.status in ('paid', 'deposit_paid', 'waived') and coalesce(later.source_held_cents, 0) = 0)`;

const paidAgainSinceEmptied = sql`exists (select 1 from booking_payment_events later where later.shop_id = emptied.shop_id and later.booking_id = emptied.booking_id and (later.occurred_at, later.seq) > (emptied.occurred_at, emptied.seq) and later.operation not in ${BRINGS_NO_MONEY} and (later.operation <> 'manual_mark' or ${laterMarkClearsWithoutMoney}))`;

const invoicePaidSinceEmptied = sql`exists (select 1 from ${orders} where ${invoiceHoldsMoney} and ${hasLineTowardFare} and ${orders.paidAt} > emptied.occurred_at and not ${orderWaitsForTheDesk})`;

const lastMoneyMoveLeftAPart = sql`coalesce((select newest.status = 'partly_refunded' from booking_payment_events newest where newest.shop_id = ${bookings.shopId} and newest.booking_id = ${bookings.id} and newest.operation not in ${PACKAGE_MOVES} order by newest.occurred_at desc, newest.seq desc limit 1), false)`;

const holdsOnlyBouncedRefunds = sql`(${lastMoneyMoveLeftAPart} and not (${packageDivesCoverSeat}) and not ${tripCreditCoversSeat} and exists (select 1 from booking_payment_events emptied where emptied.shop_id = ${bookings.shopId} and emptied.booking_id = ${bookings.id} and emptied.status = 'refunded' and not ${paidAgainSinceEmptied} and not ${invoicePaidSinceEmptied}))`;

const receiptsPayNoFare = sql`(${receiptsHoldOnlyExtras} or ${holdsOnlyBouncedRefunds})`;

export const paidOnlyExtras =
  sql`(case when ${bookingPayments.status} in ('deposit_paid', 'partly_refunded') and ${bookingPayments.provider} is not null and ${bookingPayments.handHeldCents} = 0 then ${receiptsPayNoFare} else false end)`.mapWith(
    asBoolean,
  );

export async function heldForExtrasAlone(
  db: DbExecutor,
  { shopId, bookingId }: { shopId: string; bookingId: string },
): Promise<boolean> {
  const [seat] = await db
    .select({
      extrasAlone:
        sql`${bookingPayments.provider} is not null and ${bookingPayments.handHeldCents} = 0 and ${receiptsPayNoFare}`.mapWith(
          asBoolean,
        ),
    })
    .from(bookingPayments)
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingPayments.bookingId), eq(bookings.shopId, bookingPayments.shopId)),
    )
    .where(and(eq(bookingPayments.shopId, shopId), eq(bookingPayments.bookingId, bookingId)));
  return seat?.extrasAlone ?? false;
}

export async function receiptsPayOnlyExtras(
  db: DbExecutor,
  { shopId, bookingId }: { shopId: string; bookingId: string },
): Promise<boolean> {
  const [seat] = await db
    .select({ receiptsHoldOnlyExtras })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)));
  return seat?.receiptsHoldOnlyExtras ?? false;
}

type SeatMoney = Pick<BookingPayment, "status" | "provider" | "amountCents" | "handHeldCents">;

function handHeldCents(seat: SeatMoney | null): number | null {
  if (!seat || seat.status === "unpaid") return 0;
  return seat.provider === null ? seat.amountCents : seat.handHeldCents;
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
      receiptsHoldOnlyExtras,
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
  if (!row) return null;
  if (byHandCents === 0 && row.receiptsHoldOnlyExtras) return false;
  const listCents = seatListPriceCents(row.trip, row.course, row.participantType);
  if (listCents === null) return null;
  return byHandCents + (row.receiptsCents ?? 0) >= listCents;
}
