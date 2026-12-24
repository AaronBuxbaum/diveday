import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { restoreBooking } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { mergeDiverRecords } from "./diver-merge";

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
  const [first, second, kept] = await db
    .insert(peopleWithRemoved)
    .values([
      { shopId: shop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" },
      { shopId: shop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" },
      { shopId: shop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" },
    ])
    .returning({ id: peopleWithRemoved.id });
  if (!first || !second || !kept) throw new Error("people insert failed");
  await db
    .insert(personRoles)
    .values([first, second, kept].map(({ id }) => ({ personId: id, role: "diver" as const })));
  const seatOf = (personId: string) => ({
    bookedAs: "diver" as const,
    shopId: shop.id,
    tripId: trip.id,
    personId,
    status: "cancelled" as const,
  });
  const [leftBehind, moved] = await db
    .insert(bookings)
    .values([seatOf(first.id), seatOf(second.id)])
    .returning({ id: bookings.id });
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
