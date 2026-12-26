import { and, eq, inArray, isNull } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { capabilityExpiryFor } from "@/lib/bookings/booking-capabilities";
import { nowDate } from "@/lib/time/clock";
import {
  type CapabilityPurpose,
  getOrCreateLiveLinks,
  type IssuedCapability,
  refusesDeliveredLink,
} from "./booking-capabilities";

/** One link per booking in a fixed number of statements, by {@link issueBookingCapability}'s rules. */
export async function issueBookingCapabilities(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingIds: string[];
    /** Expected current subject per booking, for sends based on an earlier scan. */
    expectedPersonIds?: ReadonlyMap<string, string>;
    expectedTripIds?: ReadonlyMap<string, string>;
    purpose: CapabilityPurpose;
    now?: Date;
    /** As {@link issueBookingCapability}'s: every token goes only into a message. */
    delivered?: boolean;
  },
): Promise<Map<string, IssuedCapability>> {
  const now = input.now ?? nowDate();
  const issued = new Map<string, IssuedCapability>();
  const bookingIds = [...new Set(input.bookingIds)];
  if (bookingIds.length === 0) return issued;
  const found = await db
    .select({ id: bookings.id, tripEndsAt: tripsWithDeleted.endsAt, personId: bookings.personId })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        inArray(bookings.id, bookingIds),
        eq(bookings.shopId, input.shopId),
        seatNotCancelled,
        isNull(peopleWithRemoved.anonymizedAt),
      ),
    );
  if (found.length === 0) return issued;
  return mintBookingCapabilities(db, {
    shopId: input.shopId,
    seats: found.map((booking) => ({ bookingId: booking.id, tripEndsAt: booking.tripEndsAt })),
    expectedPersonIds: input.expectedPersonIds,
    expectedTripIds: input.expectedTripIds,
    purpose: input.purpose,
    now,
    delivered: input.delivered,
  });
}

/** The issuing half for a caller that already read its bookings; still locks person then booking and re-checks. */
export async function mintBookingCapabilities(
  db: DbExecutor,
  input: {
    shopId: string;
    seats: Array<{ bookingId: string; tripEndsAt: Date }>;
    expectedPersonIds?: ReadonlyMap<string, string>;
    expectedTripIds?: ReadonlyMap<string, string>;
    purpose: CapabilityPurpose;
    now: Date;
    /** As {@link issueBookingCapability}'s: every token goes only into a message. */
    delivered?: boolean;
  },
): Promise<Map<string, IssuedCapability>> {
  const issue = async (tx: DbExecutor) => {
    const requested = [...new Map(input.seats.map((seat) => [seat.bookingId, seat])).values()];
    if (requested.length === 0) return new Map<string, IssuedCapability>();
    // Stable person ordering avoids deadlocks when a party spans people and
    // concurrent erasures or capability batches overlap.
    const eligible = await tx
      .select({ bookingId: bookings.id, personId: bookings.personId })
      .from(bookings)
      .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
      .where(
        and(
          inArray(
            bookings.id,
            requested.map((seat) => seat.bookingId),
          ),
          eq(bookings.shopId, input.shopId),
          seatNotCancelled,
          isNull(peopleWithRemoved.anonymizedAt),
        ),
      )
      .orderBy(peopleWithRemoved.id)
      .for("no key update", { of: peopleWithRemoved });
    const lockedBookings = await lockSeatRows(
      tx
        .select({
          bookingId: bookings.id,
          personId: bookings.personId,
          tripId: bookings.tripId,
          status: bookings.status,
          contactTypedByLeadAt: bookings.contactTypedByLeadAt,
          claimedAt: bookings.claimedAt,
        })
        .from(bookings)
        .where(
          and(
            inArray(
              bookings.id,
              eligible.map(({ bookingId }) => bookingId),
            ),
            eq(bookings.shopId, input.shopId),
          ),
        )
        .orderBy(bookings.id),
    );
    const current = new Map(lockedBookings.map((row) => [row.bookingId, row]));
    const departures = await tx
      .select({ id: tripsWithDeleted.id, endsAt: tripsWithDeleted.endsAt })
      .from(includingDeleted(tripsWithDeleted))
      .where(
        and(
          eq(tripsWithDeleted.shopId, input.shopId),
          inArray(
            tripsWithDeleted.id,
            lockedBookings.map((row) => row.tripId),
          ),
        ),
      );
    const endsAt = new Map(departures.map((trip) => [trip.id, trip.endsAt]));
    const seats = requested.flatMap((seat) => {
      const locked = current.get(seat.bookingId);
      const expected = input.expectedPersonIds?.get(seat.bookingId);
      const expectedTripId = input.expectedTripIds?.get(seat.bookingId);
      const lockedPerson = eligible.find(({ bookingId }) => bookingId === seat.bookingId)?.personId;
      const tripEndsAt = locked && endsAt.get(locked.tripId);
      const ok =
        locked &&
        tripEndsAt &&
        locked.status !== "cancelled" &&
        locked.personId === lockedPerson &&
        (!expected || locked.personId === expected) &&
        (!expectedTripId || locked.tripId === expectedTripId) &&
        !refusesDeliveredLink(input, locked);
      return ok
        ? [
            {
              bookingId: seat.bookingId,
              expiresAt: capabilityExpiryFor(tripEndsAt, input.now),
            },
          ]
        : [];
    });
    return getOrCreateLiveLinks(tx, {
      shopId: input.shopId,
      purpose: input.purpose,
      delivered: input.delivered ?? false,
      now: input.now,
      seats,
    });
  };
  return isTransactionExecutor(db) ? issue(db) : db.transaction(issue);
}
