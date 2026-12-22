import { and, desc, eq, getViewSelectedFields, inArray, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import type { BookingCheckout } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  fareCheckouts,
} from "@/db/schema";
import { allocateSettledTotal, type SettlementShare } from "@/lib/money/payments/settlement";
import { taxAddedCents } from "@/lib/money/tax";

/** The most recent checkout linked to any of these bookings. */
export async function latestCheckoutForBookingIds(
  db: DbExecutor,
  shopId: string,
  bookingIds: string[],
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select({ checkout: getViewSelectedFields(fareCheckouts) })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(fareCheckouts, eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId))
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        inArray(checkoutBookingsOfEitherPurpose.bookingId, bookingIds),
      ),
    )
    .orderBy(...unshownOrder(desc(fareCheckouts.createdAt), desc(fareCheckouts.id)))
    .limit(1);
  return row?.checkout ?? null;
}

/**
 * **What the party paid by card**, for the lead's confirmation: the
 * completed checkout this booking leads, the total Stripe itself reported as
 * settled (`settled_total_cents`, discount and tax already in it), and how
 * many seats it covered. Display only.
 *
 * Null unless every part is Stripe's own: no completed checkout, no settled
 * figure (never the asked total in its place, which a discount or tax makes
 * wrong), or a booking that is a party member's own seat rather than the one
 * that paid. Null too once anything was refunded or a seat it covered was
 * cancelled: the figure would no longer be what the party paid for.
 */
export async function settledPartyPayment(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<{ checkoutId: string; amountCents: number; currency: string; seats: number } | null> {
  const [booking] = await db
    .select({ partyLeadBookingId: bookings.partyLeadBookingId })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!booking || booking.partyLeadBookingId) return null;
  const checkout = await latestCheckoutForBookingIds(db, shopId, [bookingId]);
  if (checkout?.status !== "completed" || !checkout.settledTotalCents) return null;
  // Only while it is still the whole truth: a refund or a cancelled seat
  // since means the settled total no longer says what the party paid for.
  if (checkout.refundedCents > 0) return null;
  const covered = await db
    .select({ bookingId: checkoutBookingsOfEitherPurpose.bookingId, status: bookings.status })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      bookings,
      and(eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId), eq(bookings.shopId, shopId)),
    )
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id),
      ),
    );
  if (covered.some((seat) => seat.status === "cancelled")) return null;
  return {
    checkoutId: checkout.id,
    amountCents: checkout.settledTotalCents,
    currency: checkout.currency,
    seats: Math.max(1, covered.length),
  };
}

/** The most recent checkout for one booking — drives the confirmation page's payment panel. */
export async function getLatestCheckoutForBooking(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<BookingCheckout | null> {
  return latestCheckoutForBookingIds(db, shopId, [bookingId]);
}

/**
 * The most this checkout can have captured, for the branch where Stripe
 * reported no `amount_total` of its own (PAY-M3).
 *
 * `totalCents` is what DiveDay asked for and equals the sum of the per-booking
 * asks, so prorating against it just hands every booking its own ask back —
 * fine for an undiscounted session, wrong for a discounted one, where those
 * shares sum above what the single shared payment intent actually captured and
 * the first party member to cancel can drain more than their share of it.
 *
 * `discount_off_cents` is the whole answer: what the promotion took off *this*
 * session, recorded when the session was created from whichever promotion the
 * caller applied and however Stripe was told (a fixed coupon sparing the
 * pass-through fee, or the percent code over the gross). Never re-derived from
 * whatever deal happens to be live on the trip: that would discount full-price
 * divers on a promoted trip and under-refund people who owe nothing.
 *
 * Reads only rows, never Stripe: this runs inside the completion transaction.
 */
export function attributableTotalCents(checkout: BookingCheckout): number {
  return checkout.totalCents - (checkout.discountOffCents ?? 0);
}

export async function depositFareCents(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  stripeSessionId: string,
): Promise<number | null> {
  const [deposit] = await db
    .select({
      tripCents: checkoutBookingsOfEitherPurpose.tripCents,
      amountPerDiverCents: fareCheckouts.amountPerDiverCents,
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
    .where(
      and(
        eq(fareCheckouts.shopId, shopId),
        eq(fareCheckouts.stripeSessionId, stripeSessionId),
        eq(fareCheckouts.status, "completed"),
        eq(fareCheckouts.isDeposit, true),
      ),
    )
    .limit(1);
  return deposit ? (deposit.tripCents ?? deposit.amountPerDiverCents) : null;
}

/** The same fare as a column beside a joined `bookings` and `booking_payments`; the whole payment when no deposit checkout took it. */
export const paidTowardFareCents = sql<
  number | null
>`coalesce((select coalesce(${checkoutBookingsOfEitherPurpose.tripCents}, ${fareCheckouts.amountPerDiverCents}) from ${fareCheckouts} inner join ${checkoutBookingsOfEitherPurpose} on ${checkoutBookingsOfEitherPurpose.checkoutId} = ${fareCheckouts.id} where ${fareCheckouts.shopId} = ${bookingPayments.shopId} and ${fareCheckouts.stripeSessionId} = ${bookingPayments.providerRef} and ${fareCheckouts.isDeposit} and ${checkoutBookingsOfEitherPurpose.bookingId} = ${bookings.id} limit 1), ${bookingPayments.amountCents})`;

type CheckoutSeatAsk = {
  bookingId: string;
  tripCents: number | null;
  gearCents: number;
  passThroughCents: number;
};

export function seatAsks(
  checkout: Pick<BookingCheckout, "amountPerDiverCents">,
  linked: CheckoutSeatAsk[],
): SettlementShare[] {
  return linked.map((row) => ({
    key: row.bookingId,
    askedCents:
      (row.tripCents ?? checkout.amountPerDiverCents) + row.gearCents + row.passThroughCents,
  }));
}

/** Stripe's settled total, else the most this session could have captured (PAY-M3). */
export function capturedTotalCents(checkout: BookingCheckout): number {
  return (
    checkout.settledTotalCents ??
    attributableTotalCents(checkout) + taxAddedCents(checkout, checkout.taxCents)
  );
}

export async function heldForSeatByCheckout(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  checkoutId: string,
): Promise<number> {
  const seats = await db
    .select({
      checkout: getViewSelectedFields(fareCheckouts),
      bookingId: checkoutBookingsOfEitherPurpose.bookingId,
      tripCents: checkoutBookingsOfEitherPurpose.tripCents,
      gearCents: checkoutBookingsOfEitherPurpose.gearCents,
      passThroughCents: checkoutBookingsOfEitherPurpose.passThroughCents,
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(fareCheckouts, eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId))
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutId),
      ),
    );
  const [first] = seats;
  if (!first) return 0;
  const capturedCents = capturedTotalCents(first.checkout);
  const share = allocateSettledTotal(seatAsks(first.checkout, seats), capturedCents).get(bookingId);
  return Math.min(share ?? 0, Math.max(0, capturedCents - first.checkout.refundedCents));
}

/**
 * Record the `cus_…` Stripe created for this session, once Stripe says one
 * exists.
 *
 * Diver erasure raises its obligation against this id. Sessions are opened with
 * `customer_creation: "if_required"`, so **a null column means Stripe created
 * no Customer**, and the erasure raising nothing for it is the honest answer
 * rather than a miss.
 *
 * Write-once: the update also requires `stripe_customer_id IS NULL`, so a
 * replayed webhook or a second refresh is a no-op and Stripe's first word
 * stands. Returns whether a row moved, which is what lets the webhook fall
 * through to the tip table on the shared session-id space.
 */
export async function recordCheckoutStripeCustomer(
  db: DbExecutor,
  input: {
    stripeSessionId: string;
    stripeCustomerId: string;
    /** See markCheckoutPaidBySessionId — the same defense-in-depth cross-check. */
    expectedAccountId?: string;
  },
): Promise<boolean> {
  if (input.stripeCustomerId.trim().length === 0) return false;
  const [updated] = await db
    .update(checkoutsOfEitherPurpose)
    .set({ stripeCustomerId: input.stripeCustomerId })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.stripeSessionId, input.stripeSessionId),
        isNull(checkoutsOfEitherPurpose.stripeCustomerId),
        input.expectedAccountId === undefined
          ? undefined
          : eq(checkoutsOfEitherPurpose.stripeAccountId, input.expectedAccountId),
      ),
    )
    .returning({ id: checkoutsOfEitherPurpose.id });
  return updated !== undefined;
}

/**
 * Remember which PaymentIntent this session settled through — the one handle a
 * later `charge.refunded` or `charge.dispute.*` event carries back to the
 * checkout (ADR 20261009-stripe-reversals-reach-diveday). Write-once like the
 * Customer id above, with the same account cross-check.
 */
export async function recordCheckoutPaymentIntent(
  db: DbExecutor,
  input: { stripeSessionId: string; paymentIntentId: string; expectedAccountId?: string },
): Promise<boolean> {
  if (input.paymentIntentId.trim().length === 0) return false;
  const [updated] = await db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: input.paymentIntentId })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.stripeSessionId, input.stripeSessionId),
        isNull(checkoutsOfEitherPurpose.stripePaymentIntentId),
        input.expectedAccountId === undefined
          ? undefined
          : eq(checkoutsOfEitherPurpose.stripeAccountId, input.expectedAccountId),
      ),
    )
    .returning({ id: checkoutsOfEitherPurpose.id });
  return updated !== undefined;
}

/**
 * **Withdraw every pending checkout quoting this seat**, for a writer that has
 * just released it (the desk's "Turned away" and "Not here"; layer 3 re-review,
 * dde-3 #3). The caller holds the seat's lock, the order every checkout-retiring
 * writer takes. A tab completed afterwards lands as paid after
 * close (`markCheckoutPaidBySessionId`), money for a person to refund, never a
 * payment booked to a seat the shop may have sold.
 */
export async function expirePendingCheckoutsForBooking(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<void> {
  const linked = tx
    .select({ id: checkoutBookingsOfEitherPurpose.checkoutId })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, bookingId),
      ),
    );
  await tx
    .update(checkoutsOfEitherPurpose)
    .set({ status: "expired" })
    .where(
      and(
        eq(checkoutsOfEitherPurpose.shopId, shopId),
        eq(checkoutsOfEitherPurpose.status, "pending"),
        // The seat's quote, not a tip the diver opened on its recap.
        eq(checkoutsOfEitherPurpose.purpose, "fare"),
        inArray(checkoutsOfEitherPurpose.id, linked),
      ),
    );
}
