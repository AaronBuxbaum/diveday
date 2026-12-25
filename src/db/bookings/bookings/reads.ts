import { and, eq } from "drizzle-orm";
import { bookingRecipient } from "@/db/bookings/booking-address";
import type { AppDb, DbExecutor } from "@/db/client";
import { bookings, includingRemoved, peopleWithRemoved } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { firstRow } from "@/lib/platform/must-exist";

/** The departure one of this shop's bookings sits on, or null when it is not the shop's. */
export async function getShopBookingTripId(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  return row?.tripId ?? null;
}

/**
 * A booking on a specific trip of this shop, with its person — for the
 * confirmation panel, which must render from the database, never from URL
 * params. Scoped to the shop on the query itself (CR-007), not only through
 * whatever handed it the ids.
 */
export async function getBookingForTrip(
  db: DbExecutor,
  { shopId, tripId, bookingId }: { shopId: string; tripId: string; bookingId: string },
) {
  const [row] = await db
    .select({ booking: bookings, person: bookingRecipient(peopleWithRemoved) })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .where(
      and(
        eq(bookings.id, bookingId),
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatNotCancelled,
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The diver's name on a booking, whatever its status — for the trip activity
 * log, which has to name the person on a *removal* too, when the row it is
 * describing has just gone cancelled. `getBookingForTrip` deliberately hides
 * cancelled bookings because it feeds a confirmation panel; the log is the
 * opposite case, so this is its own narrow read rather than a loosened filter
 * on that one.
 */
export async function bookingDiverName(db: AppDb, shopId: string, bookingId: string) {
  const named = await db
    .select({ fullName: peopleWithRemoved.fullName })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  return firstRow(named, "the diver on this booking").fullName;
}
