import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { fareCheckout } from "@/db/money/checkout-purpose";
import type { BookingCheckout } from "@/db/schema";
import { bookingCheckoutBookings, bookingCheckouts, bookings } from "@/db/schema";

/** The most recent checkout linked to any of these bookings. */
export async function latestCheckoutForBookingIds(
  db: DbExecutor,
  shopId: string,
  bookingIds: string[],
): Promise<BookingCheckout | null> {
  const [row] = await db
    .select({ checkout: bookingCheckouts })
    .from(bookingCheckoutBookings)
    .innerJoin(bookingCheckouts, eq(bookingCheckouts.id, bookingCheckoutBookings.checkoutId))
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        inArray(bookingCheckoutBookings.bookingId, bookingIds),
        // A seat's payment panel, party receipt and reuse check read its fare;
        // a later tip on the same booking is not its checkout (issue #2718).
        fareCheckout(),
      ),
    )
    .orderBy(desc(bookingCheckouts.createdAt))
    .limit(1);
  return row?.checkout ?? null;
}

/**
 * **What the party paid by card**, for the lead's confirmation (#2447): the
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
    .select({ bookingId: bookingCheckoutBookings.bookingId, status: bookings.status })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the links of a checkout already read as a fare
    .innerJoin(
      bookings,
      and(eq(bookings.id, bookingCheckoutBookings.bookingId), eq(bookings.shopId, shopId)),
    )
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        eq(bookingCheckoutBookings.checkoutId, checkout.id),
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

/**
 * Record the `cus_…` Stripe created for this session, once Stripe says one
 * exists.
 *
 * Nothing local knew a Customer id for a booking checkout before this, so diver
 * erasure could raise no obligation against one — a promise silently unkept
 * rather than a bug (issue #1621). Sessions are opened with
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
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: a Stripe session-id write, the same fact on a fare or a tip
    .set({ stripeCustomerId: input.stripeCustomerId })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, input.stripeSessionId),
        isNull(bookingCheckouts.stripeCustomerId),
        input.expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, input.expectedAccountId),
      ),
    )
    .returning({ id: bookingCheckouts.id });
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
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: a Stripe session-id write, the same fact on a fare or a tip
    .set({ stripePaymentIntentId: input.paymentIntentId })
    .where(
      and(
        eq(bookingCheckouts.stripeSessionId, input.stripeSessionId),
        isNull(bookingCheckouts.stripePaymentIntentId),
        input.expectedAccountId === undefined
          ? undefined
          : eq(bookingCheckouts.stripeAccountId, input.expectedAccountId),
      ),
    )
    .returning({ id: bookingCheckouts.id });
  return updated !== undefined;
}

/**
 * **Withdraw every pending checkout quoting this seat**, for a writer that has
 * just released it (the desk's "Turned away" and "Not here"; layer 3 re-review,
 * dde-3 #3). The caller holds the seat's lock, the order every checkout-retiring
 * writer takes (issue #2335). A tab completed afterwards lands as paid after
 * close (`markCheckoutPaidBySessionId`), money for a person to refund, never a
 * payment booked to a seat the shop may have sold.
 */
export async function expirePendingCheckoutsForBooking(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<void> {
  const linked = tx
    .select({ id: bookingCheckoutBookings.checkoutId })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the update below names the fare
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        eq(bookingCheckoutBookings.bookingId, bookingId),
      ),
    );
  await tx
    .update(bookingCheckouts)
    .set({ status: "expired" })
    .where(
      and(
        eq(bookingCheckouts.shopId, shopId),
        eq(bookingCheckouts.status, "pending"),
        // The seat's quote, not a tip the diver opened on its recap.
        fareCheckout(),
        inArray(bookingCheckouts.id, linked),
      ),
    );
}
