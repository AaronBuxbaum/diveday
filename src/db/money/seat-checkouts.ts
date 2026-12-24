import { and, eq, exists, inArray, max, ne, not, notExists, or, type SQL, sql } from "drizzle-orm";
import { type AnyPgColumn, alias, QueryBuilder } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { heldForSeatByCheckout, sharesNotReturnedToSeats } from "@/db/money/checkout-shares";
import { undrawnSettlementHold } from "@/db/money/payment-operations";
import { asBoolean, asInteger, asText } from "@/db/platform/sql-values";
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
import type { ReceiptSource } from "@/lib/money/seat-source";

export type SeatCheckout = {
  id: string;
  stripeSessionId: string;
  refundedCents: number;
  capturedOnSeatCents: number;
  paidSinceRefund: boolean;
};

export type SeatSources = { checkouts: SeatCheckout[]; invoiceIds: string[] };

export type HeldElsewhere = { heldCents: number; refundedCents: number };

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
  return (await checkoutsThatPaidSeats(db, shopId, [bookingId])).get(bookingId) ?? [];
}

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

async function invoicesThatPaidSeat(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  besides: ReceiptSource,
  onlyInvoiceIds?: string[],
): Promise<HeldElsewhere> {
  const [row] = await db
    .select({
      heldCents: sql`coalesce(sum(${orders.amountPaidCents}), 0)::int`.mapWith(asInteger),
      refundedCents: sql`coalesce(sum(${orders.refundedCents}), 0)::int`.mapWith(asInteger),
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

type PaidCheckout = { id: string; stripeSessionId: string };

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
  const paidElsewhere = pairs.flatMap(({ bookingId, checkout }) => {
    const seat = seatOf.get(bookingId);
    return seat && seat.providerRef !== checkout.stripeSessionId ? [bookingId] : [];
  });
  const sources = await sourcesThatPaidSeats(db, shopId, [...new Set(paidElsewhere)]);
  const holds = ({ bookingId, checkout }: (typeof pairs)[number]) => {
    const seat = seatOf.get(bookingId);
    if (!seat) return false;
    return (
      seat.providerRef === checkout.stripeSessionId ||
      paidAlongsidePointer(sources.get(bookingId) ?? NO_SOURCES, checkout.id, seat.providerRef)
    );
  };
  const holding = pairs.filter(holds);
  const shares = await sharesNotReturnedToSeats(
    db,
    shopId,
    holding.map(({ bookingId, checkout }) => ({ bookingId, checkoutId: checkout.id })),
  );
  const shareOf = new Map(holding.map((pair, index) => [pair, shares[index] ?? 0]));
  return pairs.map((pair) => {
    const seat = seatOf.get(pair.bookingId);
    if (!seat) return null;
    const stripeHeldCents = Math.max(0, (seat.amountCents ?? 0) - seat.manualHeldCents);
    return { seat, heldCents: Math.min(stripeHeldCents, shareOf.get(pair) ?? 0) };
  });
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
