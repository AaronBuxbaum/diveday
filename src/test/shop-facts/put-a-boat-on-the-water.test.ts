import { and, eq, inArray, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripDives,
} from "@/db/schema/index";
import { listTripLostItems } from "@/features/day/lost-items/store";
import { listTripSightings } from "@/features/sites/trip-sightings";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { putABoatOnTheWater } from "./put-a-boat-on-the-water";

const ctx = fileScopedShopContext();

it("keeps the fixture captain as recorder under a different assignment read plan", async () => {
  const { db, shop } = ctx;
  const staff = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(
        eq(peopleWithRemoved.shopId, shop.id),
        inArray(peopleWithRemoved.fullName, ["Dana Reyes", "Keiko Tanaka"]),
      ),
    )
    .orderBy(peopleWithRemoved.id);
  const [firstId, lastId] = staff;
  if (!firstId || !lastId) throw new Error("Fixture needs two active staff");
  await db
    .update(peopleWithRemoved)
    .set({ fullName: "A Fixture Captain" })
    .where(eq(peopleWithRemoved.id, lastId.id));
  await db
    .update(peopleWithRemoved)
    .set({ fullName: "B Fixture Divemaster" })
    .where(eq(peopleWithRemoved.id, firstId.id));
  // The role-aware fixture picks its captain by name; the assignment primary
  // key reads person IDs in the opposite order. No production reader is mocked.
  await db.execute(sql`set local enable_seqscan = off`);
  await db.execute(sql`set local enable_bitmapscan = off`);
  const { tripId } = await putABoatOnTheWater(db, shop, { state: "outstanding" }, nowDate());
  const [captain] = await db
    .select({ id: tripAssignments.personId })
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.tripRole, "captain")));
  expect(captain?.id).toBe(lastId.id);
  const marks = await db
    .select({ recorderId: rollCallEventsBothSubjects.recordedByPersonId })
    .from(rollCallEventsBothSubjects)
    .where(
      and(
        eq(rollCallEventsBothSubjects.tripId, tripId),
        eq(rollCallEventsBothSubjects.checkpoint, "after_dive_1"),
      ),
    );
  expect(marks.length).toBeGreaterThan(0);
  expect(new Set(marks.map((mark) => mark.recorderId))).toEqual(new Set([lastId.id]));
});

it("puts a sighting at dive 1's site and a found item on the recorded departure", async () => {
  const { db, shop } = ctx;
  const { tripId } = await putABoatOnTheWater(db, shop, { state: "recorded" }, nowDate());
  const [sightings, found, [planned]] = await Promise.all([
    listTripSightings(db, shop.id, tripId),
    listTripLostItems(db, shop.id, tripId),
    db
      .select({ siteId: tripDives.diveSiteId })
      .from(tripDives)
      .where(and(eq(tripDives.tripId, tripId), eq(tripDives.diveNumber, 1))),
  ]);
  expect(new Set(sightings.map((row) => row.speciesSlug))).toEqual(
    new Set(["green-sea-turtle", "spotted-eagle-ray"]),
  );
  expect(sightings.every((row) => row.diveSiteId === planned?.siteId)).toBe(true);
  expect(found).toHaveLength(1);
});
