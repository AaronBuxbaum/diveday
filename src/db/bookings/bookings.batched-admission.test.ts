import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  cards,
  courses,
  diveSites,
  peopleWithRemoved,
  tripDives,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { DAY_MS, HOUR_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { wholeCard } from "@/test/whole-card";
import { tripAdmissionFor, tripAdmissionsFor } from "./bookings";

const ctx = fileScopedShopContext();

type Departure = { id: string; courseId: string | null; startsAt: Date };

async function departure(title: string, demands: CertificationLevel | null): Promise<Departure> {
  const startsAt = new Date(nowMs() + 20 * DAY_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 12,
    plannedDives: 1,
  });
  if (!trip) throw new Error(`createTrip refused ${title}`);
  await ctx.db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: demands, minimumCertificationIsDefault: false })
    .where(eq(tripRequirements.tripId, trip.id));
  return { id: trip.id, courseId: null, startsAt };
}

async function diver(fullName: string, level: CertificationLevel) {
  const { db, shop } = ctx;
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName })
    .returning({ id: peopleWithRemoved.id });
  if (!person) throw new Error("person insert failed");
  await db.insert(cards).values(
    wholeCard({
      kind: "level",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      level,
      identifier: `C-${person.id.slice(0, 8)}`,
      status: "verified",
    }),
  );
  return person.id;
}

it("answers every diver and departure as the one-seat gate does", async () => {
  const { db, shop } = ctx;
  const anyone = await departure("Anyone", null);
  const advancedOnly = await departure("Advanced only", "advanced_open_water");
  const deepSite = await departure("Deep site", null);
  const [wall] = await db
    .insert(diveSites)
    .values({
      shopId: shop.id,
      name: "The batched wall",
      slug: "the-batched-wall",
      minimumCertificationLevel: "advanced_open_water",
    })
    .returning({ id: diveSites.id });
  if (!wall) throw new Error("site insert failed");
  await db.delete(tripDives).where(eq(tripDives.tripId, deepSite.id));
  await db.insert(tripDives).values({ tripId: deepSite.id, diveNumber: 1, diveSiteId: wall.id });
  const session = await departure("Course session", "advanced_open_water");
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(eq(courses.shopId, shop.id))
    .limit(1);
  if (!course) throw new Error("no course");
  session.courseId = course.id;
  await db
    .update(tripsWithDeleted)
    .set({ courseId: course.id })
    .where(eq(tripsWithDeleted.id, session.id));

  const trips = [anyone, advancedOnly, deepSite, session];
  const open = await diver("Owen Open", "open_water");
  const advanced = await diver("Avery Advanced", "advanced_open_water");
  const seats = [open, advanced].flatMap((personId) => trips.map((trip) => ({ personId, trip })));

  const batched = await tripAdmissionsFor(db, shop.id, seats);
  expect(batched.map((admission) => admission.admitted)).toEqual([
    ...[true, false, false, true],
    ...[true, true, true, true],
  ]);
  const single = [];
  for (const { personId, trip } of seats) {
    single.push(
      await tripAdmissionFor(db, {
        shopId: shop.id,
        trip,
        person: { id: personId },
        identityUnconfirmed: false,
      }),
    );
  }
  expect(batched).toEqual(single);

  const alone = await tripAdmissionsFor(db, shop.id, [
    { personId: open, trip: advancedOnly },
    { personId: advanced, trip: advancedOnly },
  ]);
  expect(alone).toEqual([single[1], single[5]]);
});
