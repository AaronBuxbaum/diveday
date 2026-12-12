import { and, eq, inArray, max, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookingPaymentEvents,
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
};

export type SeatSources = { checkouts: SeatCheckout[]; invoiceIds: string[] };

export type ReceiptSource = { checkoutId: string } | { orderId: string };

export type HeldOnCheckouts = { heldCents: number; refundedCents: number };

const capturedFromStripe = (bookingId: string) =>
  and(
    eq(bookingPaymentEvents.bookingId, bookingId),
    inArray(bookingPaymentEvents.provider, ["stripe", "mixed"]),
    inArray(bookingPaymentEvents.status, [...capturedPaymentStatuses]),
  );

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
    .selectDistinct({ invoiceId: sql<string>`${orders.stripeInvoiceId}` })
    .from(orders)
    .innerJoin(
      bookingPaymentEvents,
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        capturedFromStripe(bookingId),
        eq(bookingPaymentEvents.providerRef, orders.stripeInvoiceId),
      ),
    )
    .where(and(eq(orders.shopId, shopId), eq(orders.bookingId, bookingId)));
  return {
    checkouts: await checkoutsThatPaidSeat(db, shopId, bookingId),
    invoiceIds: invoices.map((row) => row.invoiceId),
  };
}

export async function heldOnCheckouts(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  besides: ReceiptSource,
): Promise<HeldOnCheckouts> {
  const paidBy = await checkoutsThatPaidSeat(db, shopId, bookingId);
  const others = paidBy.filter(
    (checkout) => !("checkoutId" in besides) || checkout.id !== besides.checkoutId,
  );
  return {
    heldCents: others.reduce(
      (held, checkout) => held + Math.max(0, checkout.capturedOnSeatCents - checkout.refundedCents),
      0,
    ),
    refundedCents: others.reduce((refunded, checkout) => refunded + checkout.refundedCents, 0),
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
