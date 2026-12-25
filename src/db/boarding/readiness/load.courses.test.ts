import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { createCourseForm } from "@/db/training/course-forms";
import { setCourseFormRequirements } from "@/db/training/course-forms-requirements";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertCourse, insertPerson, insertTrip } from "@/test/rows";
import { listTripReadiness } from "./load";
import { upsertTripRequirements } from "./requirements";
import { readSeatEvidence, readTripTerms } from "./trip-evidence";

const ctx = fileScopedShopContext();
const DAY_MS = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(nowDate().getTime() + days * DAY_MS);

async function student() {
  const { db, shop } = ctx;
  const course = await insertCourse(db, { shopId: shop.id, certifiesLevel: "open_water" });
  const session = await insertTrip(db, shop.id, {
    courseId: course.id,
    startsAt: inDays(40),
    endsAt: inDays(40.3),
  });
  const person = await insertPerson(db, shop.id);
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: "1990-04-02" })
    .where(eq(peopleWithRemoved.id, person.id));
  const seat = await insertBooking(db, {
    shopId: shop.id,
    tripId: session.id,
    personId: person.id,
  });
  await db.update(bookings).set({ identityUnconfirmedAt: null }).where(eq(bookings.id, seat.id));
  return { course, session, person, seat };
}

it("reads a fun dive after the course as waiting on that course, and names it", async () => {
  const { db, shop } = ctx;
  const { person } = await student();
  const dive = await insertTrip(db, shop.id, { startsAt: inDays(41), endsAt: inDays(41.2) });
  await upsertTripRequirements(db, {
    shopId: shop.id,
    tripId: dive.id,
    requiresWaiver: false,
    minimumCertificationLevel: "open_water",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });
  await insertBooking(db, { shopId: shop.id, tripId: dive.id, personId: person.id });
  const [row] = await listTripReadiness(db, shop.id, dive.id);
  expect(row?.readiness.blockers.map(({ code }) => code)).toContain("certification_in_training");
});

it("holds a student for a course form nobody signed, on the session and in its evidence", async () => {
  const { db, shop } = ctx;
  const { course, session } = await student();
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  const form = await createCourseForm(db, {
    shopId: shop.id,
    title: "Course liability release",
    body: "I accept the risks of this course.",
    actorPersonId: staff.person.id,
  });
  expect(
    await setCourseFormRequirements(db, {
      mayNarrow: true,
      shopId: shop.id,
      courseId: course.id,
      formIds: [form.id],
    }),
  ).toEqual({ ok: true });
  const [row] = await listTripReadiness(db, shop.id, session.id);
  expect(row?.owedCourseForms).toHaveLength(1);

  const terms = await readTripTerms(db, shop.id, [session.id], undefined);
  const evidence = await readSeatEvidence(db, shop.id, terms, nowDate());
  expect([...evidence.courseFormsByTrip.keys()]).toEqual([session.id]);
});
