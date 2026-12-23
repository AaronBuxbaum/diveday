import { and, eq, getViewSelectedFields, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
  getShopTax,
} from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { BookingPayment } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  courses,
  divePackageEntitlements,
  orderLineItems,
  orders,
  trips,
} from "@/db/schema";
import { seatHeld } from "@/db/trips/trips-queries";
import { seatListPriceCents } from "@/lib/money/deposits";
import { type CheckoutProvider, stripeLineDescription } from "@/lib/money/payments/checkout";
import { nowDate } from "@/lib/time/clock";
import { claimCheckoutAttempt, openCheckoutPage, type StartCheckoutOutcome } from "./open";
import { depositFareCents, latestCheckoutForBookingIds } from "./reads";
import {
  checkoutCoversExactly,
  hasPageFor,
  retireStaleCheckout,
  stillQuotesCurrentCharge,
} from "./reprice";

export type DepositBalance = {
  balanceCents: number;
  tripId: string;
  tripTitle: string;
  invoiceOpen: boolean;
};

/**
 * What a seat still owes after its deposit: the list price less the *fare* the deposit took, never less the gear, tax
 * or shop fee paid beside it (ADR 20260721-deposit-cancellation-policy). Null wherever that fare is not known for
 * certain, which leaves the balance to the desk. With `invoiceOpen` the desk is already collecting it.
 */
export async function depositBalanceOf(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<DepositBalance | null> {
  const [seat] = await db
    .select({
      trip: getViewSelectedFields(trips),
      course: courses,
      participantType: bookings.participantType,
      payment: getViewSelectedFields(bookingPayments),
      depositFareCents,
      diveSpent: sql<boolean>`exists (select 1 from ${divePackageEntitlements} where ${divePackageEntitlements.shopId} = ${bookings.shopId} and ${divePackageEntitlements.bookingId} = ${bookings.id})`,
      invoiceOpen: sql<boolean>`exists (select 1 from ${orders} where ${orders.shopId} = ${bookings.shopId} and ${orders.bookingId} = ${bookings.id} and ${orders.status} = 'open' and exists (select 1 from ${orderLineItems} where ${orderLineItems.orderId} = ${orders.id} and ${orderLineItems.kind} in ('trip_fee', 'course_fee', 'e_learning_fee')))`,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .innerJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, bookings.shopId)),
    )
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatHeld))
    .limit(1);
  if (seat?.payment.status !== "deposit_paid" || seat.diveSpent) return null;
  if (seat.trip.isRehearsal || seat.trip.status === "cancelled") return null;

  const listCents = seatListPriceCents(seat.trip, seat.course, seat.participantType);
  const fareCents = fareTheDepositTook(seat.payment, seat.depositFareCents);
  if (listCents === null || fareCents === null || listCents <= fareCents) return null;
  return {
    balanceCents: listCents - fareCents,
    tripId: seat.trip.id,
    tripTitle: seat.trip.title,
    invoiceOpen: seat.invoiceOpen,
  };
}

function fareTheDepositTook(
  payment: Pick<BookingPayment, "provider" | "amountCents">,
  depositFareCents: number | null,
): number | null {
  if (payment.provider === null) return payment.amountCents;
  return payment.provider === "stripe" ? depositFareCents : null;
}

/** Hosted checkout for the rest of one seat's fare. It settles like any fare, which moves the seat to `paid`. */
export async function startBalanceCheckout(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    customerEmail: string;
    successUrl: string;
    cancelUrl: string;
    describeLine: (parts: { tripTitle: string }) => string;
  },
  checkout: CheckoutProvider = checkoutProviderFromEnvironment(),
): Promise<StartCheckoutOutcome> {
  const { shopId, bookingId } = input;
  const balance = await depositBalanceOf(db, shopId, bookingId);
  if (!balance || balance.invoiceOpen) return { ok: false, reason: "already_paid" };
  const account = await getShopStripeAccount(db, shopId);
  if (!account || !canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const { balanceCents, tripId } = balance;
  const tax = await getShopTax(db, shopId);

  const existing = await latestCheckoutForBookingIds(db, shopId, [bookingId]);
  if (existing?.status === "pending") {
    const reusable =
      hasPageFor(existing, input.customerEmail) &&
      existing.expiresAt > nowDate() &&
      (await checkoutCoversExactly(db, shopId, existing.id, [bookingId])) &&
      stillQuotesCurrentCharge(existing, {
        amountPerDiverCents: balanceCents,
        totalCents: balanceCents,
        isDeposit: false,
        ...tax,
        passThroughCents: 0,
        appliedDiscountPercent: null,
        appliedDiscountCents: null,
        promoResolved: false,
      });
    if (reusable) return { ok: true, checkout: existing, reused: true };
    await retireStaleCheckout(db, existing);
  }

  const claim = await claimCheckoutAttempt(db, { shopId, tripId, bookingIds: [bookingId] });
  if (!claim.ok) return claim;
  return openCheckoutPage(db, checkout, {
    intentId: claim.intentId,
    session: {
      stripeAccountId: account.stripeAccountId,
      currency: await getShopCurrency(db, shopId),
      lineItems: [
        {
          description: stripeLineDescription(input.describeLine(balance)),
          unitAmountCents: balanceCents,
          quantity: 1,
        },
      ],
      customerEmail: input.customerEmail,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      ...tax,
    },
    quote: {
      shopId,
      tripId,
      amountPerDiverCents: balanceCents,
      totalCents: balanceCents,
      passThroughCents: 0,
      isDeposit: false,
      dealId: null,
      promoCode: null,
      appliedDiscountPercent: null,
      appliedDiscountCents: null,
      discountOffCents: null,
    },
    seats: [{ bookingId, tripCents: balanceCents, gearCents: 0, passThroughCents: 0 }],
  });
}
