import type { AppDb } from "@/db/client";
import { pullCourseTemplateUpdates } from "@/features/training/courses";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

export async function pullAsOwner(
  db: AppDb,
  shopId: string,
  courseId: string,
  mode: Parameters<typeof pullCourseTemplateUpdates>[3],
) {
  const owner = await seededStaffPersonId(db, shopId, SEEDED_OWNER_EMAIL);
  return pullCourseTemplateUpdates(db, shopId, courseId, mode, owner);
}
