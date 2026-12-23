import { and, eq, getViewSelectedFields, inArray, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { fareHeldCents, fareInvoiceOpen } from "@/db/money/seat-fare";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
  getShopTax,
} from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { asBoolean } from "@/db/platform/sql-values";
import { bookingPayments, bookings, courses, divePackageEntitlements, trips } from "@/db/schema";
import { seatHeld } from "@/db/trips/trips-queries";
import { seatListPriceCents } from "@/lib/money/deposits";
import { type CheckoutProvider, stripeLineDescription } from "@/lib/money/payments/checkout";
import { nowDate } from "@/lib/time/clock";
import { claimCheckoutAttempt, openCheckoutPage, type StartCheckoutOutcome } from "./open";
import { latestCheckoutForBookingIds } from "./reads";
import { checkoutCoversExactly, hasPageFor, stillQuotesCurrentCharge } from "./reprice";

export type DepositBalance = {
  balanceCents: number;
  tripId: string;
  tripTitle: string;
  deskCollects: boolean;
};

/** What a part-paid seat still owes, or null where its fare is not known for certain (ADR 20260721-deposit-cancellation-policy). */
export async function depositBalanceOf(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<DepositBalance | null> {
  const balances = await depositBalancesFor(db, shopId, [bookingId]);
  return balances.get(bookingId) ?? null; // mutation-ok: a balance is an object, so ?? and || agree
}

export async function depositBalancesFor(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, DepositBalance>> {
  if (bookingIds.length === 0) return new Map(); // mutation-ok: no ids match no seat; this only saves the read
  const seats = await db
    .select({
      bookingId: bookings.id,
      trip: getViewSelectedFields(trips),
      course: courses,
      participantType: bookings.participantType,
      paymentStatus: bookingPayments.status,
      provider: bookingPayments.provider,
      fareHeldCents,
      diveSpent:
        sql`exists (select 1 from ${divePackageEntitlements} where ${divePackageEntitlements.shopId} = ${bookings.shopId} and ${divePackageEntitlements.bookingId} = ${bookings.id})`.mapWith(
          asBoolean,
        ),
      invoiceOpen: fareInvoiceOpen,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .innerJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, bookings.shopId)),
    )
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(inArray(bookings.id, [...bookingIds]), eq(bookings.shopId, shopId), seatHeld));
  return new Map(
    seats.flatMap((seat) => {
      if (seat.paymentStatus !== "deposit_paid" || seat.diveSpent) return [];
      if (seat.trip.isRehearsal || seat.trip.status === "cancelled") return [];
      if (seat.provider === "mixed") return [];

      const listCents = seatListPriceCents(seat.trip, seat.course, seat.participantType);
      const fareCents = seat.fareHeldCents;
      if (listCents === null || fareCents === null || listCents <= fareCents) return [];
      const paidAtCounter = seat.provider !== null && seat.provider !== "stripe";
      const balance: DepositBalance = {
        balanceCents: listCents - fareCents,
        tripId: seat.trip.id,
        tripTitle: seat.trip.title,
        deskCollects: seat.invoiceOpen || paidAtCounter,
      };
      return [[seat.bookingId, balance] as const];
    }),
  );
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
  if (!balance || balance.deskCollects) return { ok: false, reason: "already_paid" };
  const account = await getShopStripeAccount(db, shopId);
  if (!account || !canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const { balanceCents, tripId } = balance;
  const tax = await getShopTax(db, shopId);

  const existing = await latestCheckoutForBookingIds(db, shopId, [bookingId]);
  if (
    existing?.status === "pending" &&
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
      promoResolved: false, // mutation-ok: no balance page carries a promotion to compare
    })
  ) {
    return { ok: true, checkout: existing, reused: true };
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
