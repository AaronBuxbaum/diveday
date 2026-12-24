import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { restoreBooking } from "@/db/bookings/bookings";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { getTripWithBooked } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { mergeDiverRecords } from "./diver-merge";

const ctx = fileScopedShopContext();

async function mergedWithASeatLeftBehind(survivorStatus: "booked" | "cancelled") {
  const { db, shop } = ctx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (candidate) => candidate.capacity - candidate.booked >= 2,
  );
  if (!owner || !trip) throw new Error("fixture needs the seeded owner and an open trip");
  const [source, survivor] = await db
    .insert(peopleWithRemoved)
    .values([
      { shopId: shop.id, fullName: "Maya Rivera", phone: "+1 (305) 555-0142" },
      { shopId: shop.id, fullName: "Maya Rivera", email: "maya@example.com" },
    ])
    .returning();
  if (!source || !survivor) throw new Error("people insert failed");
  await db.insert(personRoles).values([
    { personId: source.id, role: "diver" },
    { personId: survivor.id, role: "diver" },
  ]);
  const [leftBehind, kept] = await db
    .insert(bookings)
    .values([
      {
        bookedAs: "diver",
        shopId: shop.id,
        tripId: trip.id,
        personId: source.id,
        status: "cancelled",
      },
      {
        bookedAs: "diver",
        shopId: shop.id,
        tripId: trip.id,
        personId: survivor.id,
        status: survivorStatus,
      },
    ])
    .returning({ id: bookings.id });
  if (!leftBehind || !kept) throw new Error("seat insert failed");
  const before = (await getTripWithBooked(db, shop.id, trip.id))?.booked ?? 0;
  expect(
    await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    }),
  ).toEqual({ ok: true, survivorId: survivor.id });
  const statusOf = async (id: string) =>
    (await db.select({ status: bookings.status }).from(bookings).where(eq(bookings.id, id)))[0]
      ?.status;
  const booked = async () => (await getTripWithBooked(db, shop.id, trip.id))?.booked ?? 0;
  return { db, shop, leftBehind, kept, before, statusOf, booked };
}

describe("Undo on the cancelled seat a merge left on the merged-away record", () => {
  it("does not seat the diver twice beside the kept record's live seat", async () => {
    const f = await mergedWithASeatLeftBehind("booked");
    expect(await restoreBooking(f.db, f.shop.id, f.leftBehind.id)).toBe("already_active");
    expect(await f.statusOf(f.leftBehind.id)).toBe("cancelled");
    expect(await f.booked()).toBe(f.before);
  });

  it("puts the diver back on the kept record's seat, never on the merged-away record", async () => {
    const f = await mergedWithASeatLeftBehind("cancelled");
    expect(await restoreBooking(f.db, f.shop.id, f.leftBehind.id)).toBe("restored");
    expect(await f.statusOf(f.leftBehind.id)).toBe("cancelled");
    expect(await f.statusOf(f.kept.id)).toBe("booked");
    expect(await f.booked()).toBe(f.before + 1);
  });
});
