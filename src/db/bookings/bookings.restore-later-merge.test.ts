import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertEach, insertPerson } from "@/test/rows";
import { restoreBooking } from "./bookings";

const ctx = fileScopedShopContext();

it("Undo on a seat left behind follows the diver through a later merge, as the departure log does", async () => {
  const { db, shop } = ctx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (row) => row.capacity - row.booked >= 2,
  );
  if (!owner || !trip) throw new Error("fixture needs an owner and an open trip");
  const first = await insertPerson(db, shop.id, {
    fullName: "Maya Rivera",
    phone: "+1 (305) 555-0142",
  });
  const second = await insertPerson(db, shop.id, {
    fullName: "Maya Rivera",
    phone: "+1 (305) 555-0142",
  });
  const kept = await insertPerson(db, shop.id, {
    fullName: "Maya Rivera",
    phone: "+1 (305) 555-0142",
  });
  const seatOf = (personId: string) => ({
    bookedAs: "diver" as const,
    shopId: shop.id,
    tripId: trip.id,
    personId,
    status: "cancelled" as const,
  });
  const [leftBehind, moved] = await insertEach([seatOf(first.id), seatOf(second.id)], (row) =>
    insertBooking(db, row),
  );
  if (!leftBehind || !moved) throw new Error("seat insert failed");
  for (const [personId, survivorId] of [
    [first.id, second.id],
    [second.id, kept.id],
  ] as const) {
    expect(
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId,
        survivorId,
        actorPersonId: owner.id,
      }),
    ).toEqual({ ok: true, survivorId });
  }

  expect(await restoreBooking(db, shop.id, leftBehind.id)).toBe("restored");
  const [seat] = await db.select().from(bookings).where(eq(bookings.id, moved.id));
  expect(seat).toMatchObject({ personId: kept.id, status: "booked" });
});
