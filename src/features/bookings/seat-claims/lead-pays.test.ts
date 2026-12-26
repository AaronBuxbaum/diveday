import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { groupOfFourOnABoatOfFour } from "@/db/trips/group-hold-lapse.test-support";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { issuePartySeatClaims } from "./store";

const ctx = fileScopedShopContext();

it("lets the organizer pay for a checked-in friend after the hold time, and for nobody else", async () => {
  const { db, shop } = ctx;
  const { trip, seatId } = await groupOfFourOnABoatOfFour(ctx);
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: 10_000 })
    .where(eq(tripsWithDeleted.id, trip.id));
  const past = new Date(nowDate().getTime() - 1000);
  await db.update(bookings).set({ groupHoldUntil: past }).where(eq(bookings.tripId, trip.id));
  const friends = () => issuePartySeatClaims(db, { shopId: shop.id, leadBookingId: seatId });
  const [seen] = await friends();
  if (!seen) throw new Error("the group has no friends seated");
  await markArrived(db, seen.bookingId);

  const after = await friends();
  expect(after.find((seat) => seat.bookingId === seen.bookingId)).toMatchObject({
    payable: true,
    groupHoldUntil: null,
  });
  const others = after.filter((seat) => seat.bookingId !== seen.bookingId);
  expect(others).toHaveLength(2);
  for (const seat of others) expect(seat).toMatchObject({ payable: false, groupHoldUntil: past });
});
