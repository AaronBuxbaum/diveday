import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { fareCheckout } from "@/db/money/checkout-purpose";
import { getShopCurrency, getShopTaxEnabled } from "@/db/money/stripe-accounts";
import type { BookingCheckout } from "@/db/schema";
import { bookingCheckoutBookings, bookingCheckouts, bookings, courses, trips } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { liveTrip } from "@/db/trips/trips-live";
import { isDiver } from "@/lib/bookings/participant-types";
import { checkoutCharge, seatCheckoutCharge } from "@/lib/money/deposits";
import { parsePassThroughFee, passThroughTotalCents } from "@/lib/money/pass-through-fee";
import { log } from "@/lib/platform/log";

/** What a fresh attempt right now would charge, for comparison against a stored session. */
type CurrentCharge = {
  amountPerDiverCents: number;
  totalCents: number;
  isDeposit: boolean;
  currency: string;
  taxEnabled: boolean;
  passThroughCents: number;
  /** The percent this attempt would hand Stripe, or null for no percent discount. */
  appliedDiscountPercent: number | null;
  /** The fixed minor units this attempt would take off, or null for none. */
  appliedDiscountCents: number | null;
  /**
   * Whether this caller resolved a promotion at all — *not* whether one
   * applied. See the one-directional rule in {@link stillQuotesCurrentCharge}.
   */
  promoResolved: boolean;
};

/**
 * Whether a stored pending session still quotes what the diver would be charged
 * now (PAY-L2).
 *
 * A `booking_checkouts` row is evidence of what the diver was asked for at the
 * moment it was minted, and Stripe holds those amounts for the whole life of
 * the hosted session — completing it a week later charges the old figure, not
 * today's. So every input that moves the figure is compared:
 *
 * - `amountPerDiverCents` and `isDeposit` — one `checkoutCharge` answer, two
 *   columns. They move separately: a trip repriced from $180 to $210 changes the
 *   first, and a deposit policy arriving on a $180 trip changes both *and* the
 *   meaning of the charge (part now, balance later), which the hosted page says
 *   out loud.
 * - `totalCents` — party size and this diver's priced gear, which the trip fee
 *   alone cannot see.
 * - `currency` — 18000 of one currency's minor unit is not 18000 of another's
 *   (docs ADR 20260731-shop-currency).
 *
 * **The promotion comparison is deliberately one-directional.** A caller that
 * resolved a code (`promotionCode` present) is compared strictly: a session
 * minted at a different percent, or at none, no longer matches. A caller that
 * resolved *nothing* is not evidence the discount went away — `payForBooking`
 * and the ready page's Pay button (`src/app/s/[shopSlug]/trips/[id]/actions.ts`,
 * `src/app/(token)/ready/[token]/booking-actions.ts`) never resolve a code at all, because a
 * diver returning to a session they already hold has typed nothing new. Treating
 * that silence as "the promo is gone" would retire every discounted session on
 * the diver's way back to it and re-mint at full price, which is this ticket's
 * own harm pointed the other way. Whether a code is still *live* is Stripe's
 * question, not ours: the discount is attached to the session it already
 * created, and this layer never re-litigates it.
 */
export function stillQuotesCurrentCharge(
  existing: BookingCheckout,
  current: CurrentCharge,
): boolean {
  if (!quotesCurrentTripCharge(existing, current)) return false;
  if (existing.passThroughCents !== current.passThroughCents) return false;
  if (existing.totalCents !== current.totalCents) return false;
  if (!current.promoResolved) return true;
  return (
    existing.appliedDiscountPercent === current.appliedDiscountPercent &&
    existing.appliedDiscountCents === current.appliedDiscountCents
  );
}

/**
 * The part of {@link stillQuotesCurrentCharge} that depends on nothing but the
 * trip and the shop — so it can also be answered for a lone stored row, with no
 * caller-supplied party, gear, or code to compare against (see
 * {@link retirePendingCheckoutIfRepriced}).
 */
function quotesCurrentTripCharge(
  existing: BookingCheckout,
  current: Pick<
    CurrentCharge,
    "amountPerDiverCents" | "isDeposit" | "currency" | "taxEnabled" | "passThroughCents"
  >,
): boolean {
  return (
    existing.amountPerDiverCents === current.amountPerDiverCents &&
    existing.isDeposit === current.isDeposit &&
    existing.currency === current.currency &&
    existing.taxEnabled === current.taxEnabled &&
    existing.passThroughCents === current.passThroughCents
  );
}

/**
 * The same staleness rule (PAY-L2) applied to the *other* way a pending session
 * is handed back: the confirmation panel's "Finish paying", which links
 * `booking_checkouts.checkout_url` straight to Stripe rather than going through
 * `startBookingCheckout` (`src/app/s/[shopSlug]/trips/[id]/page.tsx`). Fixing
 * only the reuse branch above would leave the most-travelled path still handing
 * over the old figure.
 *
 * Compares only what a lone row can be compared on — the trip's own charge and
 * the shop's currency. The party is whatever this row already covers, the gear
 * is this diver's own recorded selection, and the panel resolves no promotion
 * code, so none of those three is a change anyone made.
 *
 * Returns the row to keep using, or the retired one. Retired is not a dead end
 * for the diver: with no live pending checkout the panel falls through to its
 * "Pay now" form, which mints a fresh session at today's price through
 * `startBookingCheckout` — so the figure they see on Stripe's hosted page is
 * the one the shop is actually asking for.
 */
export async function retirePendingCheckoutIfRepriced(
  db: AppDb,
  shopId: string,
  existing: BookingCheckout,
): Promise<BookingCheckout> {
  if (existing.status !== "pending") return existing;

  const [tripRow] = await db
    .select({ trip: trips, course: courses })
    .from(trips)
    .leftJoin(courses, eq(courses.id, trips.courseId))
    .where(and(eq(trips.id, existing.tripId), eq(trips.shopId, shopId), liveTrip()))
    .limit(1);
  // No trip, or a trip that no longer prices at all: nothing to compare
  // against, and inventing a mismatch out of missing data would retire a
  // perfectly good session. Leave it exactly as it is.
  if (!tripRow) return existing;
  // A snorkeler's or a rider's seat is quoted on its own row at its own price
  // and never discounted by a prepaid dive, so its stored `trip_cents` is
  // exactly what that seat would be charged now. A seat repriced since (or no
  // longer priced at all) is a stale quote, the same as a diver's fare moving.
  const nonDiverSeats = (
    await db
      .select({
        participantType: bookings.participantType,
        tripCents: bookingCheckoutBookings.tripCents,
      })
      .from(bookingCheckoutBookings)
      // diveday:any-checkout-purpose: the links of a checkout already read as a fare
      .innerJoin(bookings, eq(bookings.id, bookingCheckoutBookings.bookingId))
      .where(
        and(
          eq(bookingCheckoutBookings.checkoutId, existing.id),
          eq(bookingCheckoutBookings.shopId, shopId),
          eq(bookings.shopId, shopId),
        ),
      )
  ).filter((seat) => !isDiver(seat.participantType));
  const nonDiverRepriced = nonDiverSeats.some(
    (seat) =>
      seat.tripCents !== null &&
      seat.tripCents !==
        (seatCheckoutCharge(tripRow.trip, tripRow.course, seat.participantType)?.amountCents ?? 0),
  );
  if (nonDiverRepriced) {
    await retireStaleCheckout(db, existing);
    return { ...existing, status: "expired" };
  }
  const charge = checkoutCharge(tripRow.trip, tripRow.course);
  if (charge === null) return existing;

  const currency = await getShopCurrency(db, shopId);
  const taxEnabled = await getShopTaxEnabled(db, shopId);
  const [{ diverCount }] = await db
    .select({ diverCount: sql<number>`count(*)` })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the links of a checkout already read as a fare
    .where(eq(bookingCheckoutBookings.checkoutId, existing.id));
  if (
    quotesCurrentTripCharge(existing, {
      amountPerDiverCents: charge.amountCents,
      isDeposit: charge.isDeposit,
      currency,
      taxEnabled,
      passThroughCents: passThroughTotalCents(
        parsePassThroughFee((await getShopById(db, shopId))?.passThroughFee),
        Number(diverCount ?? 0),
      ),
    })
  ) {
    return existing;
  }
  await retireStaleCheckout(db, existing);
  return { ...existing, status: "expired" };
}

/**
 * How long a session spending a capped discount's one-off coupon stays
 * payable. Stripe's floor is 30 minutes out; one more keeps the request clear
 * of it whatever the round trip takes.
 */
export const CAPPED_SESSION_LIFETIME_MS = 31 * 60 * 1000;

/** Retire every pending checkout covering any of these bookings, whatever else it covers. */
export async function retireOverlappingPendingCheckouts(
  db: AppDb,
  shopId: string,
  bookingIds: string[],
): Promise<void> {
  const overlapping = await db
    .selectDistinct({ checkout: bookingCheckouts })
    .from(bookingCheckouts)
    .innerJoin(
      bookingCheckoutBookings,
      and(
        eq(bookingCheckoutBookings.checkoutId, bookingCheckouts.id),
        eq(bookingCheckoutBookings.shopId, shopId),
      ),
    )
    .where(
      and(
        eq(bookingCheckouts.shopId, shopId),
        eq(bookingCheckouts.status, "pending"),
        // A seat's new quote never withdraws a diver's open tip.
        fareCheckout(),
        inArray(bookingCheckoutBookings.bookingId, bookingIds),
      ),
    );
  for (const { checkout } of overlapping) await retireStaleCheckout(db, checkout);
}

/**
 * Retire a pending session whose figure no longer matches, so nothing can hand
 * it back and no later completion can attribute its stale price to these seats.
 *
 * `pending → expired` is the existing terminal for "this local checkout is no
 * longer payable" — the same one `rescheduleBooking` and
 * `markCheckoutPaymentFailedBySessionId` write. Scoped to `pending` so a
 * completion that landed between the read above and this write is never
 * demoted: money that already moved outranks a stale quote.
 *
 * Deliberately touches no `booking_payments` row and no booking. The seats were
 * committed before checkout ever ran (docs ADR 20260721-checkout-at-booking) and
 * this is a quote being withdrawn, not a payment being reversed.
 */
export async function retireStaleCheckout(db: AppDb, existing: BookingCheckout): Promise<void> {
  await db
    .update(bookingCheckouts)
    // diveday:any-checkout-purpose: retires a pending fare already read by its id
    .set({ status: "expired" })
    .where(and(eq(bookingCheckouts.id, existing.id), eq(bookingCheckouts.status, "pending")));
  log("checkout.retired_stale_quote", "info", {
    shopId: existing.shopId,
    checkoutId: existing.id,
    stripeSessionId: existing.stripeSessionId,
    quotedTotalCents: existing.totalCents,
  });
}

/**
 * Whether the pending row still has a hosted page, minted for this address.
 * No page (erased, above) is not reusable; and a seat's claimer is a different
 * person from the lead who paid for it before the claim, so they are never
 * handed the lead's page, receipt and Stripe customer (issue #2474).
 */
export function hasPageFor(checkout: BookingCheckout, customerEmail: string): boolean {
  return (
    Boolean(checkout.checkoutUrl) &&
    checkout.customerEmail?.toLowerCase() === customerEmail.toLowerCase()
  );
}

/**
 * A pending session is only safe to hand out again if it covers exactly the
 * requested party. A changed composition (someone cancelled, someone joined)
 * means a different quantity and total — and completing the old session would
 * mark the *old* linked bookings paid, not the party the diver is looking at.
 */
export async function checkoutCoversExactly(
  db: DbExecutor,
  shopId: string,
  checkoutId: string,
  bookingIds: string[],
): Promise<boolean> {
  const linked = await db
    .select({ bookingId: bookingCheckoutBookings.bookingId })
    .from(bookingCheckoutBookings)
    // diveday:any-checkout-purpose: the links of a checkout already read as a fare
    // Shop-scoped like every other read in this file. The checkout was resolved
    // under the shop scope and its links are same-shop by construction, so no
    // result moves — the predicate is here so the rule holds by inspection.
    .where(
      and(
        eq(bookingCheckoutBookings.shopId, shopId),
        eq(bookingCheckoutBookings.checkoutId, checkoutId),
      ),
    );
  if (linked.length !== bookingIds.length) return false;
  const requested = new Set(bookingIds);
  return linked.every((row) => requested.has(row.bookingId));
}
