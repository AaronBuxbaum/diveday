import { createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { createTrip, takenSeatCountsFor } from "./trips";

export const HOLD_MS = 24 * HOUR_MS;

export async function groupOfFourOnABoatOfFour(
  { db, shop }: { db: AppDb; shop: { id: string } },
  leavesInMs = 72 * HOUR_MS,
) {
  const startsAt = new Date(nowDate().getTime() + leavesInMs);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Lapsing group boat",
    capacity: 4,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
  });
  if (!trip) throw new Error("the departure was not created");
  const party = await createBookingParty(
    db,
    ["Lead", "Ben", "Cleo", "Dov"].map((fullName) => ({
      actor: "public",
      shopId: shop.id,
      tripId: trip.id,
      fullName,
    })),
    { holdUntil: new Date(nowDate().getTime() + HOLD_MS) },
  );
  if (!party.ok || !party.bookings[0]) throw new Error("the group was not seated");
  const taken = async () =>
    (await takenSeatCountsFor(db, shop.id, [trip.id], nowDate())).get(trip.id)?.aboard ?? 0;
  return { trip, seatId: party.bookings[0].bookingId, taken };
}
