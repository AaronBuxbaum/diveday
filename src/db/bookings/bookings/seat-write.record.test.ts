import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertInterest, insertPerson, insertTrip } from "@/test/rows";
import { createBooking } from "./create";
import { createBookingRecord, openPartyTripGate } from "./seat-write";

const ctx = fileScopedShopContext();

async function madeBy(personId: string) {
  const [person] = await ctx.db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, personId));
  return person?.createdByBookingId;
}

it("marks a record a booking made as that booking's own", async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Noa Walkin",
  });
  if (!seat.ok) throw new Error(seat.reason);
  expect(await madeBy(seat.personId)).toBe(seat.bookingId);
});

it("never marks a diver the shop already had as made by their booking", async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const diver = await insertPerson(db, shop.id, { fullName: "Ona Regular" });
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    personId: diver.id,
  });
  expect(seat).toMatchObject({ ok: true });
  expect(await madeBy(diver.id)).toBeNull();
});

it("sells no seat on a date request when the seat cannot be tied to the request", async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const request = await insertInterest(db, {
    shopId: shop.id,
    scope: "date",
    askedBy: "diver",
    interest: "reef dive",
    name: "Ida Request",
    email: "ida-request@example.com",
  });
  await insertInterest(db, {
    shopId: shop.id,
    scope: "departure",
    askedBy: "diver",
    tripId: trip.id,
    parentInterestId: request.id,
    partySize: 1,
    offeredAt: nowDate(),
  });
  await db.execute(
    sql`create function pg_temp.lose_link() returns trigger language plpgsql as 'begin return null; end'`,
  );
  await db.execute(
    sql`create trigger lose_link before insert on date_request_offer_bookings for each row execute function pg_temp.lose_link()`,
  );
  await expect(
    createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Ida Request",
      dateRequestInterestId: request.id,
    }),
  ).rejects.toThrow("the locked date request offer to take its seat");
  expect(await db.select().from(bookings).where(eq(bookings.tripId, trip.id))).toEqual([]);
});

it("judges a party's seat by the room the party read, not by a second reading", async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id, { capacity: 4 });
  const seat = {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Pia Party",
  } as const;
  const gate = mustExist(await openPartyTripGate(db, seat), "the party's departure");
  expect(gate.capacity).toBe(4);
  expect(await createBookingRecord(db, seat, [], { ...gate, capacity: 0 })).toMatchObject({
    ok: false,
    reason: "trip_full",
  });
  expect(await createBookingRecord(db, seat, [], gate)).toMatchObject({ ok: true });
});
