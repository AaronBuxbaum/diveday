// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courseTemplateSnapshot, getCourseTemplate } from "@/content/course-templates";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { courses, tripRequirements } from "@/db/schema/index";
import { createTrip, listStaff, setTripCrew } from "@/db/trips/trips";
import { HOUR_MS, MINUTE_MS, nowMs } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { getCourseBySlug, pullCourseTemplateUpdates } from "./store";

const ctx = fileScopedShopContext();

const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_SESSION_OFFSET_MS = 180 * DAY_MS;

async function sessionLevel(db: AppDb, shopId: string, tripId: string) {
  const [row] = await db
    .select({ level: tripRequirements.minimumCertificationLevel })
    .from(tripRequirements)
    .where(and(eq(tripRequirements.tripId, tripId), eq(tripRequirements.shopId, shopId)));
  return row?.level;
}

async function openCourseAwaitingAnOpenWaterTemplate() {
  const { db, shop } = ctx;
  const template = getCourseTemplate("advanced-open-water-diver");
  if (!template) throw new Error("template missing");
  const baseline = { ...courseTemplateSnapshot(template), minimumCertificationLevel: null };
  const course = await getCourseBySlug(db, shop.id, template.slug);
  if (!course) throw new Error("seeded course missing");
  await db
    .update(courses)
    .set({
      minimumCertificationLevel: null,
      sourceTemplateVersion: template.version - 1,
      sourceTemplateSnapshot: baseline,
    })
    .where(and(eq(courses.id, course.id), eq(courses.shopId, shop.id)));
  const instructor = (await listStaff(db, shop.id)).find((entry) =>
    entry.roles.includes("instructor"),
  );
  if (!instructor) throw new Error("seeded instructor missing");
  const session = async (offsetMs: number) => {
    const startsAt = new Date(nowMs() + offsetMs);
    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title: `Level sync session ${offsetMs}`,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("session not created");
    if (!(await setTripCrew(db, shop.id, trip.id, [instructor.person.id])))
      throw new Error("instructor not rostered");
    return trip.id;
  };
  return { db, shopId: shop.id, courseId: course.id, session };
}

describe("a course session's level follows its course until it starts", () => {
  it("raises an open session's level with its course, so the sale and the dock agree", async () => {
    const { db, shopId, courseId, session } = await openCourseAwaitingAnOpenWaterTemplate();
    const open = await session(OPEN_SESSION_OFFSET_MS);
    expect(await sessionLevel(db, shopId, open)).toBeNull();

    expect(
      (await pullCourseTemplateUpdates(db, shopId, courseId, "preserve-shop-edits")).status,
    ).toBe("updated");

    expect(
      await createBooking(db, {
        actor: "staff",
        shopId,
        tripId: open,
        fullName: "Uncarded Student",
        email: "uncarded.student@example.com",
      }),
    ).toEqual({ ok: false, reason: "course_prerequisite" });
    expect(await sessionLevel(db, shopId, open)).toBe("open_water");
  });

  it("keeps a stricter level the shop chose for one session", async () => {
    const { db, shopId, courseId, session } = await openCourseAwaitingAnOpenWaterTemplate();
    const rescueOnly = await session(OPEN_SESSION_OFFSET_MS);
    await db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: "rescue" })
      .where(and(eq(tripRequirements.tripId, rescueOnly), eq(tripRequirements.shopId, shopId)));

    await pullCourseTemplateUpdates(db, shopId, courseId, "preserve-shop-edits");

    expect(await sessionLevel(db, shopId, rescueOnly)).toBe("rescue");
  });

  it("leaves a session that has sailed with the level it sailed under", async () => {
    const { db, shopId, courseId, session } = await openCourseAwaitingAnOpenWaterTemplate();
    const sailed = await session(-2 * DAY_MS);

    await pullCourseTemplateUpdates(db, shopId, courseId, "preserve-shop-edits");

    expect(await sessionLevel(db, shopId, sailed)).toBeNull();
  });

  it("still changes a session a minute before it starts", async () => {
    const { db, shopId, courseId, session } = await openCourseAwaitingAnOpenWaterTemplate();
    const soon = await session(2 * HOUR_MS);
    advanceClock(2 * HOUR_MS - MINUTE_MS);

    await pullCourseTemplateUpdates(db, shopId, courseId, "preserve-shop-edits");

    expect(await sessionLevel(db, shopId, soon)).toBe("open_water");
  });

  for (const [moment, sinceStartMs] of [
    ["at its start", 0],
    ["half an hour into boarding", 30 * MINUTE_MS],
  ] as const) {
    it(`leaves a session ${moment} with the level it opened under`, async () => {
      const { db, shopId, courseId, session } = await openCourseAwaitingAnOpenWaterTemplate();
      const started = await session(2 * HOUR_MS);
      advanceClock(2 * HOUR_MS + sinceStartMs);

      await pullCourseTemplateUpdates(db, shopId, courseId, "preserve-shop-edits");

      expect(await sessionLevel(db, shopId, started)).toBeNull();
    });
  }
});
