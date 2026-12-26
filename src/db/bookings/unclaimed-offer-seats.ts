import { and, count, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asInteger } from "@/db/platform/sql-values";
import { bookings, dateRequestOfferBookings, interests } from "@/db/schema";
import { seatTaken } from "@/db/trips/trips-queries";

// no-shop-ok: a piece of a query, tied to the shop of the query it sits in
export function unclaimedOfferSeats(db: DbExecutor, now: Date) {
  const linkedSeats = db
    .select({ seats: count() })
    .from(dateRequestOfferBookings)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, dateRequestOfferBookings.bookingId),
        eq(bookings.shopId, dateRequestOfferBookings.shopId),
        eq(bookings.tripId, interests.tripId),
        seatTaken(now),
      ),
    )
    .where(
      and(
        eq(dateRequestOfferBookings.shopId, interests.shopId),
        eq(dateRequestOfferBookings.interestId, interests.id),
      ),
    );
  return sql`coalesce(sum(greatest(coalesce(${interests.partySize}, 0) - (${linkedSeats}), 0)), 0)::int`.mapWith(
    asInteger,
  );
}
