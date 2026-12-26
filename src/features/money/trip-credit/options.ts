import { and, asc, eq, getViewSelectedFields, gt, isNull, not, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookingPayments, bookings, shops, trips } from "@/db/schema";
import { groupHoldAllowsPayment } from "@/db/trips/group-hold-lapse";
import { seatCheckoutCharge } from "@/lib/money/deposits";
import { nowDate } from "@/lib/time/clock";
import { unsupportedTripCreditSource } from "./sources";

/** Advisory quotes only. Redemption repeats every eligibility and price check under locks. */
export async function tripCreditBookingOptions(
  db: DbExecutor,
  { shopId, personId, bookingId }: { shopId: string; personId: string; bookingId?: string },
) {
  const rows = await db
    .select({
      booking: bookings,
      trip: getViewSelectedFields(trips),
      passThroughFee: shops.passThroughFee,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.shopId, shopId), eq(bookingPayments.bookingId, bookings.id)),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.personId, personId),
        bookingId ? eq(bookings.id, bookingId) : undefined,
        eq(bookings.status, "booked"),
        groupHoldAllowsPayment(nowDate()),
        isNull(bookings.identityUnconfirmedAt),
        eq(bookings.wantsNitrox, false),
        eq(trips.status, "scheduled"),
        isNull(trips.courseId),
        eq(trips.isPrivate, false),
        eq(trips.isRehearsal, false),
        gt(trips.startsAt, nowDate()),
        eq(shops.taxEnabled, false),
        or(
          isNull(bookingPayments.id),
          and(eq(bookingPayments.status, "unpaid"), isNull(bookingPayments.provider)),
        ),
        not(unsupportedTripCreditSource(shopId, bookings.id)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(bookings.id))
    .limit(20);
  return rows.flatMap(({ booking, trip, passThroughFee }) => {
    if (passThroughFee || booking.paidRentalKinds.length) return [];
    const charge = seatCheckoutCharge(trip, null, booking.participantType);
    return charge
      ? [
          {
            bookingId: booking.id,
            tripId: trip.id,
            title: trip.title,
            startsAt: trip.startsAt,
            fareCents: charge.amountCents + charge.balanceDueCents,
          },
        ]
      : [];
  });
}

/**
 * The full fare of one plain diver seat on this departure, when trip credit
 * could cover it, or null. Advisory, for the booking form's "Use my trip
 * credit" (ADR 20261125-diver-sign-in): the redemption after the seat is booked
 * repeats every check under its locks.
 */
export function plainSeatCreditFare(
  trip: Parameters<typeof seatCheckoutCharge>[0] & {
    courseId: string | null;
    isPrivate: boolean;
    isRehearsal: boolean;
    status: string;
    startsAt: Date;
  },
  shop: { taxEnabled: boolean; passThroughFee: unknown },
  now: Date = nowDate(),
): number | null {
  if (
    trip.courseId !== null ||
    trip.isPrivate ||
    trip.isRehearsal ||
    trip.status !== "scheduled" ||
    trip.startsAt <= now ||
    shop.taxEnabled ||
    shop.passThroughFee
  )
    return null;
  // A charge is only ever positive (`checkoutCharge`): no fare is no charge.
  const charge = seatCheckoutCharge(trip, null, "diver");
  return charge ? charge.amountCents + charge.balanceDueCents : null;
}
