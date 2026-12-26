/**
 * **Wrapped up's Money card** (ADR 20261117-trip-page-clock): one departure's
 * money, read from what is already recorded, no new state. Each seat's
 * current payment (`booking_payments`, the newest entry), what it still owes
 * (`paymentMarkFactsForTrip`, the roster's own arithmetic), and the rental
 * gear it paid for: a completed checkout's gear subtotal and the rental lines
 * of an order that holds money, each less its share of what was refunded. Shop-scoped on
 * every table.
 */

import { and, eq, inArray, not, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { handedBackSince } from "@/db/money/checkout-shares";
import { queryAll } from "@/db/platform/query-helpers";
import { asBoolean, asInteger } from "@/db/platform/sql-values";
import { fareCheckouts } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  orderLineItems,
  orders,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { paymentMarkFactsForTrip } from "@/features/money/payment-marks";
import { orderStatusesHoldingMoney } from "@/lib/money/order-status";
import { netOfRefund, type TripMoney, tallyTripMoney } from "./rules";

export async function getTripMoney(
  db: DbExecutor,
  shop: { id: string; currency: string },
  tripId: string,
): Promise<TripMoney> {
  const shopId = shop.id;
  const ofTrip = and(eq(bookings.tripId, tripId), eq(bookings.shopId, shopId));
  const [seats, facts, gear, rentalLines] = await queryAll(db, [
    () =>
      db
        .select({
          bookingId: bookings.id,
          live: sql`(${seatNotCancelled})`.mapWith(asBoolean),
          paymentStatus: bookingPayments.status,
          amountCents: bookingPayments.amountCents,
        })
        .from(bookings)
        .leftJoin(
          bookingPayments,
          and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
        )
        .where(ofTrip),
    () => paymentMarkFactsForTrip(db, shopId, tripId),
    () =>
      db
        .select({
          bookingId: checkoutBookingsOfEitherPurpose.bookingId,
          cents: checkoutBookingsOfEitherPurpose.gearCents,
          totalCents: fareCheckouts.totalCents,
          refundedCents: fareCheckouts.refundedCents,
        })
        .from(checkoutBookingsOfEitherPurpose)
        .innerJoin(
          fareCheckouts,
          and(
            eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId),
            eq(fareCheckouts.shopId, shopId),
            eq(fareCheckouts.tripId, tripId),
            eq(fareCheckouts.status, "completed"),
          ),
        )
        .innerJoin(
          bookings,
          and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), ofTrip),
        )
        .where(
          and(
            eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
            not(handedBackSince(sql`${fareCheckouts.id}`)),
          ),
        ),
    () =>
      db
        .select({
          bookingId: orders.bookingId,
          cents: sql`sum(${orderLineItems.quantity} * ${orderLineItems.unitAmountCents})`.mapWith(
            asInteger,
          ),
          totalCents: orders.totalCents,
          refundedCents: orders.refundedCents,
        })
        .from(orderLineItems)
        .innerJoin(
          orders,
          and(
            eq(orders.id, orderLineItems.orderId),
            eq(orders.shopId, shopId),
            inArray(orders.status, orderStatusesHoldingMoney),
          ),
        )
        .innerJoin(bookings, and(eq(bookings.id, orders.bookingId), ofTrip))
        .where(
          and(
            eq(orderLineItems.shopId, shopId),
            inArray(orderLineItems.kind, ["rental"]),
            not(handedBackSince(sql`${orders.id}`)),
          ),
        )
        .groupBy(orders.id),
  ]);
  const rental = new Map<string, number>();
  for (const row of [...gear, ...rentalLines]) {
    if (!row.bookingId) continue;
    const kept = netOfRefund(row.cents, row.totalCents, row.refundedCents);
    rental.set(row.bookingId, (rental.get(row.bookingId) ?? 0) + kept);
  }
  return tallyTripMoney(
    seats.map((seat) => ({
      live: seat.live,
      paymentStatus: seat.paymentStatus,
      amountCents: seat.amountCents,
      owedCents: facts.get(seat.bookingId)?.balanceOwedCents ?? null,
      rentalCents: rental.get(seat.bookingId) ?? 0,
    })),
    shop.currency,
  );
}
