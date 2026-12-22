import { and, eq, getViewSelectedFields } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { countConsumedEntitlementsForBookings } from "@/db/money/dive-packages";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
  getShopTaxEnabled,
} from "@/db/money/stripe-accounts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { BookingPayment } from "@/db/schema";
import { bookingPayments, bookings, courses, trips } from "@/db/schema";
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

export type DepositBalance = { balanceCents: number; tripId: string; tripTitle: string };

/**
 * What a seat still owes after its deposit: the list price less the *fare* the deposit took, never less the gear, tax
 * or shop fee paid beside it (ADR 20260721-deposit-cancellation-policy). Null wherever that fare is not known for
 * certain, which leaves the balance to the desk.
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
  if (seat?.payment.status !== "deposit_paid") return null;
  if (seat.trip.isRehearsal || seat.trip.status === "cancelled") return null;
  const consumed = await countConsumedEntitlementsForBookings(db, shopId, [bookingId]);
  if ((consumed.get(bookingId) ?? 0) > 0) return null;

  const listCents = seatListPriceCents(seat.trip, seat.course, seat.participantType);
  const fareCents = await fareTheDepositTook(db, shopId, bookingId, seat.payment);
  if (listCents === null || fareCents === null || listCents <= fareCents) return null;
  return {
    balanceCents: listCents - fareCents,
    tripId: seat.trip.id,
    tripTitle: seat.trip.title,
  };
}

async function fareTheDepositTook(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  payment: Pick<BookingPayment, "provider" | "providerRef" | "amountCents">,
): Promise<number | null> {
  if (payment.provider === null) return payment.amountCents;
  if (payment.provider !== "stripe" || !payment.providerRef) return null;
  return depositFareCents(db, shopId, bookingId, payment.providerRef);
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
  const account = await getShopStripeAccount(db, shopId);
  if (!account || !canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const balance = await depositBalanceOf(db, shopId, bookingId);
  if (!balance) return { ok: false, reason: "already_paid" };
  const { balanceCents, tripId } = balance;
  const taxEnabled = await getShopTaxEnabled(db, shopId);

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
        taxEnabled,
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
      taxEnabled,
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
