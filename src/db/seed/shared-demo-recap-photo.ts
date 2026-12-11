import { and, asc, desc, eq, inArray, isNull, lt, ne } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, peopleWithRemoved, recapPhotos, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips/trips-live";
import { nowDate } from "@/lib/time/clock";
import { HISTORY_DIVER_NAMES } from "./history";
import { commonsImage } from "./images";

/** A history-only diver shares a bundled photo on a different boat from the pinned recap. */
export async function seedSharedDemoRecapPhoto(
  db: DbExecutor,
  shopId: string,
  primaryTripId: string,
): Promise<void> {
  const now = nowDate();
  const [seat] = await db
    .select({ bookingId: bookings.id, tripId: trips.id })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .innerJoin(
      peopleWithRemoved,
      and(eq(peopleWithRemoved.id, bookings.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.status, "booked"),
        isNull(bookings.identityUnconfirmedAt),
        inArray(peopleWithRemoved.fullName, [...HISTORY_DIVER_NAMES]),
        ne(trips.id, primaryTripId),
        eq(trips.status, "scheduled"),
        lt(trips.endsAt, now),
        liveTrip(),
      ),
    )
    .orderBy(
      desc(trips.endsAt),
      asc(trips.title),
      asc(peopleWithRemoved.fullName),
      asc(bookings.id),
    )
    .limit(1);
  if (!seat) throw new Error("seed: no completed secondary recap booking");
  await db.insert(recapPhotos).values({
    shopId,
    bookingId: seat.bookingId,
    tripId: seat.tripId,
    imageUrl: commonsImage("French Angelfish Molasses Reef 20080309.jpg"),
    caption: null,
    sharedWithBoatAt: now,
    createdAt: now,
  });
}
