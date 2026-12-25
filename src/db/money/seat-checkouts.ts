import { and, eq, exists, inArray, max, ne, notExists, type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, alias, QueryBuilder } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { heldOnSeats } from "@/db/money/seat-sources";
import { asBoolean, asText } from "@/db/platform/sql-values";
import type { BookingPayment } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookingPayments,
  checkoutBookingsOfEitherPurpose,
  fareCheckouts,
  orders,
} from "@/db/schema";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";

export type SeatCheckout = {
  id: string;
  stripeSessionId: string;
  refundedCents: number;
  capturedOnSeatCents: number;
  paidSinceRefund: boolean;
};

export type SeatSources = { checkouts: SeatCheckout[]; invoiceIds: string[] };

const capturedFromStripe = and(
  inArray(bookingPaymentEvents.provider, ["stripe", "mixed"]),
  inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses]),
);

export const invoicePaidItsSeat =
  sql`exists (select 1 from ${bookingPaymentEvents} where ${bookingPaymentEvents.shopId} = ${orders.shopId} and ${bookingPaymentEvents.bookingId} = ${orders.bookingId} and ${bookingPaymentEvents.providerRef} = ${orders.stripeInvoiceId} and ${bookingPaymentEvents.status} in ('deposit_paid', 'paid', 'partly_refunded'))`.mapWith(
    asBoolean,
  );

const paidEntry = alias(bookingPaymentEvents, "paid_entry");
const freshStart = alias(bookingPaymentEvents, "fresh_start");

export const paidSinceSeatWasRefunded = (
  shopId: AnyPgColumn | string,
  bookingId: AnyPgColumn | string,
  paymentRef: AnyPgColumn,
): SQL =>
  exists(
    new QueryBuilder()
      .select({ id: paidEntry.id })
      .from(paidEntry)
      .where(
        and(
          eq(paidEntry.shopId, shopId),
          eq(paidEntry.bookingId, bookingId),
          eq(paidEntry.providerRef, paymentRef),
          inArray(paidEntry.status, [...capturedPaymentStatuses]),
          notExists(
            new QueryBuilder()
              .select({ id: freshStart.id })
              .from(freshStart)
              .where(
                and(
                  eq(freshStart.shopId, paidEntry.shopId),
                  eq(freshStart.bookingId, paidEntry.bookingId),
                  eq(freshStart.previousStatus, "refunded"),
                  ne(freshStart.status, "refunded"),
                  ne(freshStart.operation, "refund_failed"),
                  sql`(${freshStart.occurredAt}, ${freshStart.seq}) > (${paidEntry.occurredAt}, ${paidEntry.seq})`,
                ),
              ),
          ),
        ),
      ),
  );

async function checkoutsThatPaidSeats(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, SeatCheckout[]>> {
  const paidSeat = checkoutBookingsOfEitherPurpose.bookingId;
  const rows = await db
    .select({
      bookingId: paidSeat,
      id: fareCheckouts.id,
      stripeSessionId: fareCheckouts.stripeSessionId,
      refundedCents: fareCheckouts.refundedCents,
      capturedOnSeatCents: max(bookingPaymentEvents.amountCents),
      paidSinceRefund:
        sql`${paidSinceSeatWasRefunded(shopId, paidSeat, fareCheckouts.stripeSessionId)}`.mapWith(
          asBoolean,
        ),
    })
    .from(fareCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, fareCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        inArray(paidSeat, [...bookingIds]),
      ),
    )
    .innerJoin(
      bookingPaymentEvents,
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, paidSeat),
        capturedFromStripe,
        eq(bookingPaymentEvents.providerRef, fareCheckouts.stripeSessionId),
      ),
    )
    .where(and(eq(fareCheckouts.shopId, shopId), eq(fareCheckouts.status, "completed")))
    .groupBy(paidSeat, fareCheckouts.id, fareCheckouts.stripeSessionId, fareCheckouts.refundedCents)
    .orderBy(fareCheckouts.id);
  const bySeat = new Map<string, SeatCheckout[]>();
  for (const { bookingId, capturedOnSeatCents, ...checkout } of rows)
    bySeat.set(bookingId, [
      ...(bySeat.get(bookingId) ?? []),
      { ...checkout, capturedOnSeatCents: capturedOnSeatCents ?? 0 },
    ]);
  return bySeat;
}

export async function sourcesThatPaidSeat(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<SeatSources> {
  return (await sourcesThatPaidSeats(db, shopId, [bookingId])).get(bookingId) ?? NO_SOURCES;
}

const NO_SOURCES: SeatSources = { checkouts: [], invoiceIds: [] };

async function sourcesThatPaidSeats(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, SeatSources>> {
  if (bookingIds.length === 0) return new Map();
  const invoices = await db
    .selectDistinct({
      bookingId: bookingPaymentEvents.bookingId,
      invoiceId: sql`${orders.stripeInvoiceId}`.mapWith(asText),
    })
    .from(orders)
    .innerJoin(
      bookingPaymentEvents,
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, orders.bookingId),
        inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses]),
        eq(bookingPaymentEvents.providerRef, orders.stripeInvoiceId),
      ),
    )
    .where(and(eq(orders.shopId, shopId), inArray(orders.bookingId, [...bookingIds])));
  const checkouts = await checkoutsThatPaidSeats(db, shopId, bookingIds);
  return new Map(
    bookingIds.map((bookingId) => [
      bookingId,
      {
        checkouts: checkouts.get(bookingId) ?? [],
        invoiceIds: invoices
          .filter((row) => row.bookingId === bookingId)
          .map((row) => row.invoiceId),
      },
    ]),
  );
}

type PaidCheckout = { id: string };

type SeatHeld = { seat: BookingPayment; heldCents: number };

export async function seatHeldFromCheckout(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  checkout: PaidCheckout,
): Promise<SeatHeld | null> {
  const [held] = await seatsHeldFromCheckouts(db, shopId, [{ bookingId, checkout }]);
  return held ?? null;
}

export async function seatsHeldFromCheckouts(
  db: DbExecutor,
  shopId: string,
  pairs: readonly { bookingId: string; checkout: PaidCheckout }[],
): Promise<(SeatHeld | null)[]> {
  if (pairs.length === 0) return [];
  const captured = await db
    .select()
    .from(bookingPayments)
    .where(
      and(
        eq(bookingPayments.shopId, shopId),
        inArray(bookingPayments.bookingId, [...new Set(pairs.map((pair) => pair.bookingId))]),
        inArray(bookingPayments.status, [...capturedPaymentStatuses]),
      ),
    );
  const seatOf = new Map(captured.map((seat) => [seat.bookingId, seat]));
  const held = await heldOnSeats(db, shopId, [...seatOf.keys()]);
  return pairs.map(({ bookingId, checkout }) => {
    const seat = seatOf.get(bookingId);
    return seat ? { seat, heldCents: held.get(bookingId)?.get(checkout.id) ?? 0 } : null;
  });
}
