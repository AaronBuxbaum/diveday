import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { upsertTripRequirements } from "@/db/boarding/readiness";
import { courses } from "@/db/schema";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertCard, insertPerson, insertTrip, insertTripAssignment } from "@/test/rows";
import { createBooking } from "./create";

const ctx = fileScopedShopContext();

it("sells the dive a diver's booked course will qualify them for, and not to one with no course", async () => {
  const { db, shop } = ctx;
  const [advanced] = await db
    .select()
    .from(courses)
    .where(
      and(eq(courses.shopId, shop.id), eq(courses.sourceTemplateSlug, "advanced-open-water-diver")),
    );
  if (!advanced) throw new Error("seeded advanced course missing");
  const session = await insertTrip(db, shop.id, {
    courseId: advanced.id,
    startsAt: new Date(nowMs() + 40 * DAY_MS),
  });
  const teacher = await insertPerson(db, shop.id, { roles: ["instructor"] });
  await insertTripAssignment(db, { shopId: shop.id, tripId: session.id, personId: teacher.id });
  const deep = await insertTrip(db, shop.id, { startsAt: new Date(nowMs() + 45 * DAY_MS) });
  await upsertTripRequirements(db, {
    shopId: shop.id,
    tripId: deep.id,
    requiresWaiver: false,
    minimumCertificationLevel: "advanced_open_water",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: false,
  });
  const carded = async (fullName: string) => {
    const diver = await insertPerson(db, shop.id, { fullName });
    await insertCard(db, {
      shopId: shop.id,
      personId: diver.id,
      level: "open_water",
      identifier: fullName,
      status: "verified",
      reviewedAt: new Date(nowMs()),
      reviewedByPersonId: teacher.id,
    });
    return diver.id;
  };
  const book = (tripId: string, personId: string) =>
    createBooking(db, { actor: "staff", shopId: shop.id, tripId, personId });

  const student = await carded("Tomas Ruiz");
  expect(await book(session.id, student)).toMatchObject({ ok: true });
  expect(await book(deep.id, student)).toMatchObject({ ok: true });
  expect(await book(deep.id, await carded("Ada Brennan"))).toMatchObject({
    ok: false,
    reason: "trip_prerequisite",
  });
});
