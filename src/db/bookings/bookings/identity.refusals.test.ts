import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { splitBookingIdentity } from "./identity";

const ctx = fileScopedShopContext();
const DAY_MS = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(nowDate().getTime() + days * DAY_MS);

async function heldSeats(contacts: { name: string; phone: string }[]) {
  const { db, shop } = ctx;
  const matched = await insertPerson(db, shop.id);
  const seats: { id: string; tripId: string }[] = [];
  for (const [index, contact] of contacts.entries()) {
    const trip = await insertTrip(db, shop.id, {
      startsAt: inDays(30 + index),
      endsAt: inDays(30.2 + index),
    });
    const seat = await insertBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: matched.id,
      identityUnconfirmedAt: nowDate(),
      identityBookedAs: "Lucia Vega",
      heldEmergencyContactName: contact.name,
      heldEmergencyContactPhone: contact.phone,
    });
    seats.push({ id: seat.id, tripId: trip.id });
  }
  const [staff] = await listStaff(db, shop.id);
  const [first, ...others] = seats;
  if (!staff || !first) throw new Error("fixture missing");
  const split = () =>
    splitBookingIdentity(db, {
      shopId: shop.id,
      bookingId: first.id,
      actorPersonId: staff.person.id,
      fullName: "Lucia Vega",
      adultAttested: true,
      sameNameSeatIds: others.map((seat) => seat.id),
    });
  const holders = async () =>
    (
      await db
        .select({ personId: bookings.personId })
        .from(bookings)
        .where(
          inArray(
            bookings.id,
            seats.map((seat) => seat.id),
          ),
        )
    ).map((row) => row.personId);
  return { db, matched, first, split, holders };
}

const ROSA = { name: "Rosa Vega", phone: "+34 600 333 444" };
const INES = { name: "Ines Vega", phone: "+34 600 555 666" };

describe("a split that is refused moves no seat", () => {
  it("when the seats hold different emergency contacts, and goes through when they agree", async () => {
    const differing = await heldSeats([ROSA, INES]);
    expect(await differing.split()).toEqual({ ok: false, reason: "held_contact_conflict" });
    expect(await differing.holders()).toEqual([differing.matched.id, differing.matched.id]);
    expect(await (await heldSeats([ROSA, ROSA])).split()).toMatchObject({ ok: true, seats: 2 });
  });

  it.each([
    ["is over", { startsAt: inDays(-2), endsAt: inDays(-1.8) }],
    ["was called off", calledOffColumns()],
    ["was deleted", { deletedAt: nowDate() }],
  ])("when the departure %s", async (_what, change) => {
    const { db, matched, first, split, holders } = await heldSeats([ROSA]);
    await db.update(tripsWithDeleted).set(change).where(eq(tripsWithDeleted.id, first.tripId));
    expect(await split()).toEqual({ ok: false, reason: "departure_closed" });
    expect(await holders()).toEqual([matched.id]);
  });
});
