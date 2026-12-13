import { and, eq } from "drizzle-orm";
import { recordRollCall } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { boats, bookings, courses, peopleWithRemoved, tripsWithDeleted } from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { seedOperationalTrust } from "./operational-trust";

const PRINTED_COURSE_TITLE = "Scuba Refresher";

/**
 * **A five-dive departure with a long passenger list** (`fiveDivePrint`): a
 * synthetic log for the print harness, never real shop data, with one seat
 * marked missing after dive five so the printed log carries every column.
 */
export async function logFiveDivesForPrint(
  db: AppDb,
  shop: { id: string; timezone: string },
  now: Date,
) {
  const state = await seedOperationalTrust(db, shop, "capacity", now);
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.shopId, shop.id), eq(courses.title, PRINTED_COURSE_TITLE)));
  const [actor] = await listStaff(db, shop.id);
  if (!course || !actor) throw new Error("five-dive print fixture requires a course and crew");
  await db
    .update(boats)
    .set({ capacity: 20, certifiedTotalPersons: 22 })
    .where(eq(boats.id, state.boatId));
  await db
    .update(tripsWithDeleted)
    .set({ courseId: course.id, plannedDives: 5, capacity: 20 })
    .where(and(eq(tripsWithDeleted.shopId, shop.id), eq(tripsWithDeleted.id, state.tripId)));
  const [first] = state.seats;
  if (!first) throw new Error("five-dive print fixture requires a passenger");
  await db
    .update(peopleWithRemoved)
    .set({
      emergencyContactName: "Alexandria Fitzgerald-Sullivan",
      emergencyContactPhone: "+1-305-555-0148",
    })
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.id, first.personId)));
  for (let index = 0; index < 10; index++) {
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId: shop.id,
        fullName: `Print passenger ${index + 1}`,
        emergencyContactName: "Alexandria Fitzgerald-Sullivan",
        emergencyContactPhone: "+1-305-555-0148",
      })
      .returning();
    if (!person) throw new Error("five-dive print fixture passenger missing");
    await db
      .insert(bookings)
      .values({ shopId: shop.id, tripId: state.tripId, personId: person.id, bookedAs: "diver" });
  }
  const mark = await recordRollCall(db, {
    shopId: shop.id,
    tripId: state.tripId,
    bookingId: first.bookingId,
    recordedByPersonId: actor.person.id,
    checkpoint: "after_dive_5",
    status: "not_boarded",
    occurredAt: now,
  });
  if (!mark.ok) throw new Error(`five-dive print mark refused: ${mark.reason}`);
  return { tripId: state.tripId };
}
