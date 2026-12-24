import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings, tripAssignments } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  insertBooking,
  insertPerson,
  insertRoles,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { mergeDiverRecords } from "./diver-merge";

const ctx = fileScopedShopContext();

it("clears plans involving a merged person before moving their booking", async () => {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const source = await insertPerson(db, shop.id, {
    fullName: "Maya Rivera",
    phone: "+1 (305) 555-0142",
    roles: [],
  });
  const survivor = await insertPerson(db, shop.id, {
    fullName: "Maya Rivera",
    email: "maya@example.com",
    roles: [],
  });
  const helper = await insertPerson(db, shop.id, { fullName: "Helper" });
  await insertRoles(db, source.id, "diver");
  await insertRoles(db, survivor.id, "diver");
  const trip = await insertTrip(db, shop.id, {
    title: "Planning trip",
    startsAt: new Date(nowDate().getTime() + 24 * 60 * 60 * 1000),
    endsAt: new Date(nowDate().getTime() + 25 * 60 * 60 * 1000),
    capacity: 10,
  });
  const seat = await insertBooking(
    db,
    { shopId: shop.id, tripId: trip.id, personId: source.id },
    {
      trainingPlanInstructorPersonId: owner,
      trainingPlanByPersonId: owner,
      trainingPlanAt: nowDate(),
    },
  );
  await insertTripAssignment(
    db,
    { shopId: shop.id, tripId: trip.id, personId: helper.id },
    {
      tripRole: "crew",
      trainingPlanInstructorPersonId: source.id,
      trainingPlanByPersonId: owner,
      trainingPlanAt: nowDate(),
    },
  );
  expect(
    (
      await mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner,
      })
    ).ok,
  ).toBe(true);
  const [afterSeat] = await db.select().from(bookings).where(eq(bookings.id, seat.id));
  const [afterCrew] = await db
    .select()
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.personId, helper.id)));
  expect(afterSeat).toMatchObject({
    personId: survivor.id,
    trainingPlanInstructorPersonId: null,
    trainingPlanByPersonId: null,
    trainingPlanAt: null,
  });
  expect(afterCrew).toMatchObject({
    trainingPlanInstructorPersonId: null,
    trainingPlanByPersonId: null,
    trainingPlanAt: null,
  });
});
