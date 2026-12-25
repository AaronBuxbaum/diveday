import { and, desc, eq, inArray } from "drizzle-orm";
import type { AppTransaction, DbExecutor } from "@/db/client";
import {
  type SetPaymentInput,
  setBookingPaymentIfNotFinal,
  setSeatSource,
} from "@/db/money/payments";
import { bookingPaymentEvents, bookings, fareCheckouts, orders } from "@/db/schema";
import type { ShopCurrency } from "@/lib/money/money";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import type { ReceiptSource } from "@/lib/money/seat-source";
import { heldBySeatSource } from "@/lib/money/seat-source";
import { nowDate } from "@/lib/time/clock";
import { openSeatCheckout } from "@/test/seat-checkout";

type SeatPaymentInput = SetPaymentInput & { amountCents?: number | null; handHeldCents?: number };

type Receipt = {
  shopId: string;
  bookingId: string;
  ref: string;
  cents: number;
  isDeposit: boolean;
  currency: ShopCurrency;
};

async function findReceipt(
  db: DbExecutor,
  { shopId, ref }: Pick<Receipt, "shopId" | "ref">,
): Promise<ReceiptSource | null> {
  const [checkout] = await db
    .select({ id: fareCheckouts.id })
    .from(fareCheckouts)
    .where(eq(fareCheckouts.stripeSessionId, ref));
  if (checkout) return { checkoutId: checkout.id };
  const [order] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), eq(orders.stripeInvoiceId, ref)));
  return order ? { orderId: order.id } : null;
}

async function newestReceipt(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<ReceiptSource | null> {
  const [entry] = await db
    .select()
    .from(bookingPaymentEvents)
    .where(
      and(
        eq(bookingPaymentEvents.shopId, shopId),
        eq(bookingPaymentEvents.bookingId, bookingId),
        inArray(bookingPaymentEvents.sourceKind, ["checkout", "order"]),
      ),
    )
    .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq))
    .limit(1);
  if (entry?.checkoutId) return { checkoutId: entry.checkoutId };
  return entry?.orderId ? { orderId: entry.orderId } : null;
}

async function openReceipt(db: DbExecutor, receipt: Receipt): Promise<ReceiptSource> {
  const { shopId, bookingId, ref, cents, isDeposit, currency } = receipt;
  const [seat] = await db
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  if (!seat) throw new Error("openReceipt: no such seat");
  const created = await openSeatCheckout(db, {
    shopId,
    tripId: seat.tripId,
    bookingIds: [bookingId],
    cents,
    isDeposit,
    accountId: "acct_named_receipt",
    sessionId: ref,
    paymentIntentId: `pi_${ref}`,
    currency,
    settledAt: nowDate(),
  });
  return { checkoutId: created.id };
}

async function heldNow(db: DbExecutor, shopId: string, bookingId: string) {
  return heldBySeatSource(
    await db
      .select()
      .from(bookingPaymentEvents)
      .where(
        and(eq(bookingPaymentEvents.shopId, shopId), eq(bookingPaymentEvents.bookingId, bookingId)),
      )
      .orderBy(desc(bookingPaymentEvents.occurredAt), desc(bookingPaymentEvents.seq)),
  );
}

const WITHOUT_RECEIPT = new Map([
  ["dive_package", "dive_package"],
  ["trip_credit", "trip_credit"],
  ["trip_credit_returned", "trip_credit"],
] as const);

export async function setBookingPayment(db: DbExecutor, input: SeatPaymentInput) {
  const { shopId, bookingId, provider, providerRef, currency } = input;
  if (!provider)
    return setSeatSource(db, {
      ...input,
      source: {
        from: "hand",
        holds: input.status === "refunded" ? 0 : (input.amountCents ?? null),
      },
    });
  for (const [name, from] of WITHOUT_RECEIPT)
    if (name === provider) return setSeatSource(db, { ...input, source: { from } });
  if (!isCapturedPaymentStatus(input.status) || typeof input.amountCents !== "number")
    return setSeatSource(db, { ...input, source: { from: "decision" } });
  const byHandCents = input.handHeldCents ?? 0;
  const byReceiptCents = input.amountCents - byHandCents;
  const lines = await heldNow(db, shopId, bookingId);
  const heldByHandCents = lines.get("hand") ?? 0;
  const ref = providerRef ?? `counter_${bookingId}`;
  const from =
    (await findReceipt(db, { shopId, ref })) ??
    (input.status === "partly_refunded" ? await newestReceipt(db, shopId, bookingId) : null) ??
    (await openReceipt(db, {
      shopId,
      bookingId,
      ref,
      cents: byReceiptCents,
      isDeposit: input.status === "deposit_paid",
      currency,
    }));
  const id = "checkoutId" in from ? from.checkoutId : from.orderId;
  let elsewhereCents = 0;
  for (const [source, cents] of lines)
    if (source !== "hand" && source !== id) elsewhereCents += cents;
  const holds = Math.max(0, byReceiptCents - elsewhereCents);
  if (heldByHandCents === byHandCents)
    return setSeatSource(db, { ...input, source: { from, holds } });
  if (holds !== (lines.get(id) ?? 0))
    await setSeatSource(db, {
      ...input,
      status: "deposit_paid",
      provider: "stripe",
      providerRef: ref,
      source: { from, holds },
    });
  return setSeatSource(db, { ...input, source: { from: "hand", holds: byHandCents } });
}

export async function settleReceipt(db: AppTransaction, input: SeatPaymentInput) {
  const { shopId, bookingId, currency, amountCents, providerRef } = input;
  const cents = amountCents ?? 0;
  const ref = providerRef ?? `counter_${bookingId}`;
  const isDeposit = input.status === "deposit_paid";
  const receiptSource =
    (await findReceipt(db, { shopId, ref })) ??
    (await openReceipt(db, { shopId, bookingId, ref, cents, isDeposit, currency }));
  return setBookingPaymentIfNotFinal(db, { ...input, amountCents: cents, receiptSource });
}
