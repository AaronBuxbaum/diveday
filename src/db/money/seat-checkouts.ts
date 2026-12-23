import { and, eq, exists, inArray, max, ne, not, notExists, or, type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, alias, QueryBuilder } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { heldForSeatByCheckout, shareNotReturnedToSeat } from "@/db/money/checkout-shares";
import { undrawnSettlementHold } from "@/db/money/payment-operations";
import type { BookingPayment } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookingPayments,
  checkoutBookingsOfEitherPurpose,
  fareCheckouts,
  orders,
  paymentOperationIntents,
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

export type ReceiptSource = { checkoutId: string } | { orderId: string };

export type HeldElsewhere = { heldCents: number; refundedCents: number };

const capturedFromStripe = (bookingId: string) =>
  and(
    eq(bookingPaymentEvents.bookingId, bookingId),
    inArray(bookingPaymentEvents.provider, ["stripe", "mixed"]),
    inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses]),
  );

export const invoicePaidItsSeat = sql<boolean>`exists (select 1 from ${bookingPaymentEvents} where ${bookingPaymentEvents.shopId} = ${orders.shopId} and ${bookingPaymentEvents.bookingId} = ${orders.bookingId} and ${bookingPaymentEvents.providerRef} = ${orders.stripeInvoiceId} and ${bookingPaymentEvents.status} in ('deposit_paid', 'paid', 'partly_refunded'))`;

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

export function providerOfMoneyHeld(
  seat: Pick<BookingPayment, "provider">,
  manualHeldCents: number,
): string | null {
  if (manualHeldCents > 0) return "mixed";
  return seat.provider === "mixed" ? "stripe" : seat.provider;
}

export async function checkoutsThatPaidSeat(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<SeatCheckout[]> {
  const rows = await db
    .select({
      id: fareCheckouts.id,
      stripeSessionId: fareCheckouts.stripeSessionId,
      refundedCents: fareCheckouts.refundedCents,
      capturedOnSeatCents: max(bookingPaymentEvents.amountCents),
      paidSinceRefund: sql<boolean>`${paidSinceSeatWasRefunded(shopId, bookingId, fareCheckouts.stripeSessionId)}`,
    })
    .from(fareCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, fareCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
      ),
    )
    .innerJoin(
      bookingPaymentEvents,
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        capturedFromStripe(bookingId),
        eq(bookingPaymentEvents.providerRef, fareCheckouts.stripeSessionId),
      ),
    )
    .where(and(eq(fareCheckouts.shopId, shopId), eq(fareCheckouts.status, "completed")))
    .groupBy(fareCheckouts.id, fareCheckouts.stripeSessionId, fareCheckouts.refundedCents)
    .orderBy(fareCheckouts.id);
  return rows.map((row) => ({ ...row, capturedOnSeatCents: row.capturedOnSeatCents ?? 0 }));
}

export async function sourcesThatPaidSeat(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<SeatSources> {
  const invoices = await db
    .select({ invoiceId: sql<string>`${orders.stripeInvoiceId}` })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), eq(orders.bookingId, bookingId), invoicePaidItsSeat));
  return {
    checkouts: await checkoutsThatPaidSeat(db, shopId, bookingId),
    invoiceIds: invoices.map((row) => row.invoiceId),
  };
}

async function invoicesThatPaidSeat(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  besides: ReceiptSource,
  onlyInvoiceIds?: string[],
): Promise<HeldElsewhere> {
  const [row] = await db
    .select({
      heldCents: sql<number>`coalesce(sum(${orders.amountPaidCents}), 0)::int`,
      refundedCents: sql<number>`coalesce(sum(${orders.refundedCents}), 0)::int`,
    })
    .from(orders)
    .where(
      and(
        eq(orders.shopId, shopId),
        eq(orders.bookingId, bookingId),
        inArray(orders.status, ["paid", "partly_refunded", "refunded"]),
        "orderId" in besides ? ne(orders.id, besides.orderId) : undefined,
        or(
          not(invoicePaidItsSeat),
          paidSinceSeatWasRefunded(shopId, bookingId, orders.stripeInvoiceId),
        ),
        onlyInvoiceIds ? inArray(orders.stripeInvoiceId, onlyInvoiceIds) : undefined,
        notExists(
          db
            .select({ id: paymentOperationIntents.id })
            .from(paymentOperationIntents)
            .where(
              and(
                eq(paymentOperationIntents.shopId, shopId),
                eq(paymentOperationIntents.orderId, orders.id),
                undrawnSettlementHold(),
              ),
            ),
        ),
      ),
    );
  return { heldCents: row?.heldCents ?? 0, refundedCents: row?.refundedCents ?? 0 };
}

export async function heldOnOtherSources(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  besides: ReceiptSource,
  onSeat?: SeatSources,
): Promise<HeldElsewhere> {
  const paidBy = onSeat?.checkouts ?? (await checkoutsThatPaidSeat(db, shopId, bookingId));
  const others = paidBy.filter(
    (checkout) =>
      checkout.paidSinceRefund &&
      (!("checkoutId" in besides) || checkout.id !== besides.checkoutId),
  );
  const invoices = await invoicesThatPaidSeat(db, shopId, bookingId, besides, onSeat?.invoiceIds);
  let heldCents = invoices.heldCents;
  for (const checkout of others)
    heldCents += await heldForSeatByCheckout(db, { shopId, bookingId, checkoutId: checkout.id });
  return {
    heldCents,
    refundedCents: others.reduce(
      (refunded, checkout) => refunded + checkout.refundedCents,
      invoices.refundedCents,
    ),
  };
}

export function paidAlongsidePointer(
  paidBy: SeatSources,
  checkoutId: string,
  pointer: string | null,
): boolean {
  const paying = new Set<string | null>([
    ...paidBy.checkouts.map((checkout) => checkout.stripeSessionId),
    ...paidBy.invoiceIds,
  ]);
  return paidBy.checkouts.some((checkout) => checkout.id === checkoutId) && paying.has(pointer);
}

export async function seatHeldFromCheckout(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  checkout: { id: string; stripeSessionId: string },
): Promise<{ seat: BookingPayment; heldCents: number } | null> {
  const [seat] = await db
    .select()
    .from(bookingPayments)
    .where(
      and(
        eq(bookingPayments.shopId, shopId),
        eq(bookingPayments.bookingId, bookingId),
        inArray(bookingPayments.status, [...capturedPaymentStatuses]),
      ),
    );
  if (!seat) return null;
  const stripeHeldCents = Math.max(0, (seat.amountCents ?? 0) - seat.manualHeldCents);
  if (seat.providerRef !== checkout.stripeSessionId) {
    const paidBy = await sourcesThatPaidSeat(db, shopId, bookingId);
    if (!paidAlongsidePointer(paidBy, checkout.id, seat.providerRef)) return { seat, heldCents: 0 };
  }
  const shareCents = await shareNotReturnedToSeat(db, {
    shopId,
    bookingId,
    checkoutId: checkout.id,
  });
  return { seat, heldCents: Math.min(stripeHeldCents, shareCents) };
}

export async function stripeHeldAfterRefund(
  db: DbExecutor,
  shopId: string,
  seat: Pick<BookingPayment, "bookingId" | "amountCents" | "manualHeldCents">,
  checkoutId: string,
  refundCents: number,
): Promise<number> {
  const heldCents = Math.max(0, (seat.amountCents ?? 0) - seat.manualHeldCents);
  const onSeat = await sourcesThatPaidSeat(db, shopId, seat.bookingId);
  const elsewhere = await heldOnOtherSources(db, shopId, seat.bookingId, { checkoutId }, onSeat);
  return Math.max(heldCents - refundCents, Math.min(heldCents, elsewhere.heldCents));
}
