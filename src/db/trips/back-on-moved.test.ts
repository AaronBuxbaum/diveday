import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createBookingParty, moveBooking } from "@/db/bookings/bookings";
import { bookings } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { backOnOffer } from "./back-on-notices";
import { createTrip, reinstateTrip, setTripStatus } from "./trips";

const ctx = fileScopedShopContext();
const HOUR = 60 * 60 * 1000;

async function departure(title: string, hoursOut: number) {
  const startsAt = new Date(nowDate().getTime() + hoursOut * HOUR);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip could not be created");
  return trip;
}

async function bookedDaysAgo(tripId: string, fullName: string) {
  const party = await createBookingParty(ctx.db, [
    { actor: "staff", shopId: ctx.shop.id, tripId, fullName },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const { bookingId } = party.bookings[0];
  await ctx.db
    .update(bookings)
    .set({ createdAt: new Date(nowDate().getTime() - 48 * HOUR) })
    .where(eq(bookings.id, bookingId));
  return bookingId;
}

it("leaves out a diver moved aboard after the departure was back on", async () => {
  const { db, shop } = ctx;
  const trip = await departure("Back On Two-Tank", 30);
  const other = await departure("Other Boat", 54);
  await bookedDaysAgo(trip.id, "Lucía Ruiz");
  const moving = await bookedDaysAgo(other.id, "Moved Mo");
  const ids = { shopId: shop.id, tripId: trip.id, actorPersonId: null };
  await setTripStatus(db, { ...ids, status: "cancelled" });
  await reinstateTrip(db, ids);
  const moved = await moveBooking(db, {
    shopId: shop.id,
    fromTripId: other.id,
    toTripId: trip.id,
    bookingId: moving,
    now: new Date(nowDate().getTime() + HOUR),
  });
  expect(moved.ok).toBe(true);
  expect((await backOnOffer(db, shop.id, trip.id))?.toTell).toBe(1);
});
