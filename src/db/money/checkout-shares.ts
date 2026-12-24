import { and, eq, getViewSelectedFields, inArray, type SQL, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asBoolean, asInteger } from "@/db/platform/sql-values";
import type { BookingCheckout } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookings,
  checkoutBookingsOfEitherPurpose,
  fareCheckouts,
} from "@/db/schema";
import { allocateSettledTotal, type SettlementShare } from "@/lib/money/payments/settlement";
import { taxAddedCents } from "@/lib/money/tax";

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

const seatAskedCents = sql`(coalesce(${checkoutBookingsOfEitherPurpose.tripCents}, ${fareCheckouts.amountPerDiverCents}) + ${checkoutBookingsOfEitherPurpose.gearCents} + ${checkoutBookingsOfEitherPurpose.passThroughCents})`;

const checkoutAskedCents = sql`(select sum(coalesce(seat.trip_cents, ${fareCheckouts.amountPerDiverCents}) + seat.gear_cents + seat.pass_through_cents) from booking_checkout_bookings seat where seat.checkout_id = ${fareCheckouts.id})`;

export const checkoutChargedCents =
  sql`coalesce(${fareCheckouts.settledTotalCents}, ${fareCheckouts.totalCents} + case when ${fareCheckouts.taxInclusive} then 0 else coalesce(${fareCheckouts.taxCents}, 0) end)`.mapWith(
    asInteger,
  );

export function seatShare(cents: SQL): SQL<number> {
  return sql`coalesce(round(${cents} * ${seatAskedCents}::numeric / nullif(${checkoutAskedCents}, 0)), 0)::int`.mapWith(
    asInteger,
  );
}

export const checkoutPaidThisSeat =
  sql`exists (select 1 from ${bookingPaymentEvents} where ${bookingPaymentEvents.shopId} = ${bookings.shopId} and ${bookingPaymentEvents.bookingId} = ${bookings.id} and ${bookingPaymentEvents.providerRef} = ${fareCheckouts.stripeSessionId} and ${bookingPaymentEvents.provider} in ('stripe', 'mixed') and ${bookingPaymentEvents.status} in ('deposit_paid', 'paid', 'partly_refunded'))`.mapWith(
    asBoolean,
  );

export const checkoutStillHoldsSeatMoney =
  sql`${checkoutBookingsOfEitherPurpose.refundedToSeatCents} < floor(${seatAskedCents} * coalesce(${fareCheckouts.settledTotalCents}, ${fareCheckouts.totalCents})::numeric / nullif(${fareCheckouts.totalCents}, 0))`.mapWith(
    asBoolean,
  );

export function handedBackSince(paidBy: SQL): SQL {
  return sql`exists (select 1 from booking_payment_events returned where returned.shop_id = ${bookings.shopId} and returned.booking_id = ${bookings.id} and returned.source_kind = 'decision' and returned.status = 'refunded' and exists (select 1 from booking_payment_events before where before.shop_id = returned.shop_id and before.booking_id = returned.booking_id and before.seq < returned.seq and ${paidBy} in (before.checkout_id, before.order_id)) and not exists (select 1 from booking_payment_events later where later.shop_id = returned.shop_id and later.booking_id = returned.booking_id and later.seq > returned.seq and ${paidBy} in (later.checkout_id, later.order_id)))`;
}

export const fareTakenByCheckouts = (landingSessionId?: string | null) =>
  sql`(select sum(greatest(0, coalesce(${checkoutBookingsOfEitherPurpose.tripCents}, ${fareCheckouts.amountPerDiverCents}) - ${checkoutBookingsOfEitherPurpose.refundedToSeatCents})) from ${fareCheckouts} inner join ${checkoutBookingsOfEitherPurpose} on ${checkoutBookingsOfEitherPurpose.checkoutId} = ${fareCheckouts.id} where ${fareCheckouts.shopId} = ${bookings.shopId} and ${checkoutBookingsOfEitherPurpose.bookingId} = ${bookings.id} and ${fareCheckouts.status} = 'completed' and ((${checkoutPaidThisSeat} and not ${handedBackSince(sql`${fareCheckouts.id}`)}) or ${landingSessionId ? eq(fareCheckouts.stripeSessionId, landingSessionId) : sql`false`}))`;

const seatShareNotAllReturned = sql`(${checkoutBookingsOfEitherPurpose.refundedToSeatCents} = 0 or ${checkoutBookingsOfEitherPurpose.refundedToSeatCents} + 1 < ${seatShare(checkoutChargedCents)})`;

const chargeNotAllReturned = sql`(${fareCheckouts.refundedCents} = 0 or ${fareCheckouts.refundedCents} < ${checkoutChargedCents})`;

export const checkoutHoldsMoneyForSeat =
  sql`exists (select 1 from ${fareCheckouts} inner join ${checkoutBookingsOfEitherPurpose} on ${checkoutBookingsOfEitherPurpose.checkoutId} = ${fareCheckouts.id} where ${fareCheckouts.shopId} = ${bookings.shopId} and ${checkoutBookingsOfEitherPurpose.bookingId} = ${bookings.id} and ${fareCheckouts.status} = 'completed' and ${chargeNotAllReturned} and ${seatShareNotAllReturned})`.mapWith(
    asBoolean,
  );

type SeatOnCheckout = { bookingId: string; checkoutId: string };

type SeatShare = { notReturnedToSeatCents: number; leftOnCheckoutCents: number };

async function seatSharesOfCheckouts(
  db: DbExecutor,
  shopId: string,
  pairs: readonly SeatOnCheckout[],
): Promise<(SeatShare | null)[]> {
  if (pairs.length === 0) return []; // mutation-ok: no pairs ask for no rows; this only saves the read
  const rows = await db
    .select({
      checkout: getViewSelectedFields(fareCheckouts),
      bookingId: checkoutBookingsOfEitherPurpose.bookingId,
      tripCents: checkoutBookingsOfEitherPurpose.tripCents,
      gearCents: checkoutBookingsOfEitherPurpose.gearCents,
      passThroughCents: checkoutBookingsOfEitherPurpose.passThroughCents,
      refundedToSeatCents: checkoutBookingsOfEitherPurpose.refundedToSeatCents,
    })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(fareCheckouts, eq(fareCheckouts.id, checkoutBookingsOfEitherPurpose.checkoutId))
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
        inArray(checkoutBookingsOfEitherPurpose.checkoutId, [
          ...new Set(pairs.map((pair) => pair.checkoutId)),
        ]),
      ),
    );
  const seatsByCheckout = Map.groupBy(rows, (row) => row.checkout.id);
  return pairs.map(({ bookingId, checkoutId }) => {
    const seats = seatsByCheckout.get(checkoutId) ?? [];
    const seat = seats.find((row) => row.bookingId === bookingId);
    if (!seat) return null;
    const { checkout, refundedToSeatCents } = seat;
    const capturedCents = capturedTotalCents(checkout);
    const allocated = allocateSettledTotal(seatAsks(checkout, seats), capturedCents);
    // mutation-ok: the seat is one of `seats`, so it always has an allocation
    const share = allocated.get(bookingId) ?? 0;
    return {
      notReturnedToSeatCents: Math.max(0, share - refundedToSeatCents),
      leftOnCheckoutCents: Math.max(0, capturedCents - checkout.refundedCents),
    };
  });
}

export async function heldForSeatByCheckout(
  db: DbExecutor,
  { shopId, bookingId, checkoutId }: { shopId: string; bookingId: string; checkoutId: string },
): Promise<number> {
  const [share] = await seatSharesOfCheckouts(db, shopId, [{ bookingId, checkoutId }]);
  return share ? Math.min(share.notReturnedToSeatCents, share.leftOnCheckoutCents) : 0;
}

export async function shareNotReturnedToSeat(
  db: DbExecutor,
  { shopId, bookingId, checkoutId }: { shopId: string; bookingId: string; checkoutId: string },
): Promise<number> {
  const [share] = await seatSharesOfCheckouts(db, shopId, [{ bookingId, checkoutId }]);
  return share ? share.notReturnedToSeatCents : 0;
}

export async function sharesNotReturnedToSeats(
  db: DbExecutor,
  shopId: string,
  pairs: readonly SeatOnCheckout[],
): Promise<number[]> {
  const shares = await seatSharesOfCheckouts(db, shopId, pairs);
  return shares.map((share) => (share ? share.notReturnedToSeatCents : 0));
}

export async function capRefundsToSeats(
  db: DbExecutor,
  checkout: { shopId: string; id: string },
  checkoutRefundedCents: number,
): Promise<number> {
  const seats = await db
    .update(checkoutBookingsOfEitherPurpose)
    .set({
      refundedToSeatCents: sql`least(${checkoutBookingsOfEitherPurpose.refundedToSeatCents}, ${checkoutRefundedCents}::int)`,
    })
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, checkout.shopId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id),
      ),
    )
    .returning({ id: checkoutBookingsOfEitherPurpose.id });
  return seats.length;
}

export async function countRefundToSeat(
  db: DbExecutor,
  seat: { shopId: string; bookingId: string; checkoutId: string },
  refundCents: number,
): Promise<void> {
  await db
    .update(checkoutBookingsOfEitherPurpose)
    .set({
      refundedToSeatCents: sql`greatest(0, ${checkoutBookingsOfEitherPurpose.refundedToSeatCents} + ${refundCents})`,
    })
    .where(
      and(
        eq(checkoutBookingsOfEitherPurpose.shopId, seat.shopId),
        eq(checkoutBookingsOfEitherPurpose.bookingId, seat.bookingId),
        eq(checkoutBookingsOfEitherPurpose.checkoutId, seat.checkoutId),
      ),
    );
}
