import { and, eq } from "drizzle-orm";
import { courseTemplateSnapshot, getCourseTemplate } from "@/content/course-templates";
import type { AppDb } from "@/db/client";
import { courses, tripRequirements } from "@/db/schema/index";
import { createTrip, listStaff, setTripCrew } from "@/db/trips/trips";
import { nowMs } from "@/lib/time/clock";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { getCourseBySlug, pullCourseTemplateUpdates } from "./store";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const OPEN_SESSION_OFFSET_MS = 180 * DAY_MS;

export async function sessionLevel(db: AppDb, shopId: string, tripId: string) {
  const [row] = await db
    .select({ level: tripRequirements.minimumCertificationLevel })
    .from(tripRequirements)
    .where(and(eq(tripRequirements.tripId, tripId), eq(tripRequirements.shopId, shopId)));
  return row?.level;
}

export async function openCourseAwaitingAnOpenWaterTemplate(ctx: {
  db: AppDb;
  shop: { id: string };
}) {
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
  const pull = async () =>
    pullCourseTemplateUpdates(
      db,
      shop.id,
      course.id,
      "preserve-shop-edits",
      await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    );
  return { db, shopId: shop.id, courseId: course.id, session, pull };
}
