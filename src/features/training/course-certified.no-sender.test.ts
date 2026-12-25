// @vitest-environment node
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { peopleWithRemoved } from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { tellCourseCertified } from "./course-certified";

const ctx = fileScopedShopContext();

it("says a phone-only student was not told when this deployment can text nobody", async () => {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const session = trips.find((trip) => trip.title.startsWith("Advanced Open Water Diver"));
  if (!session) throw new Error("the seeded shop is missing a course session");
  const [student] = await getTripRoster(db, shop.id, session.id);
  if (!student) throw new Error("the seeded course session has an empty roster");
  await db
    .update(peopleWithRemoved)
    .set({ email: null, phone: "+13055550142" })
    .where(eq(peopleWithRemoved.id, student.person.id));
  expect(
    await tellCourseCertified(db, {
      shopId: shop.id,
      personId: student.person.id,
      tripId: session.id,
      certificationId: randomUUID(),
      level: "advanced_open_water",
      recordedAt: new Date("2026-10-25T15:00:00Z"),
    }),
  ).toBe("not_sent");
});
