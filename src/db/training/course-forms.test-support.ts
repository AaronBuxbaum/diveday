import { and, eq } from "drizzle-orm";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import { courseFormVersions } from "@/db/schema";
import { fillCourseFormText } from "@/lib/training/course-forms";
import { getCourseFormsForBooking } from "./course-forms-enrollment";
import {
  type CourseFormGuardianInput,
  courseFormDisplayDigest,
  type SignCourseFormOutcome,
  signCourseFormForLink,
} from "./course-forms-sign";

/**
 * Sign a course form as the student's own link does: a fresh `course_forms`
 * link for the seat and the digest of the words the page would show. A test
 * goes through the same bearer recheck a diver does; there is no other door.
 */
export async function signCourseForm(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    formVersionId: string;
    signerName: string;
    agreed: boolean;
    guardian?: CourseFormGuardianInput;
    now?: Date;
  },
): Promise<SignCourseFormOutcome> {
  const issued = await issueBookingCapability(db, {
    shopId: input.shopId,
    bookingId: input.bookingId,
    purpose: "course_forms",
  });
  const forms = await getCourseFormsForBooking(db, input.shopId, input.bookingId, input.now);
  const [version] = await db
    .select({ body: courseFormVersions.body })
    .from(courseFormVersions)
    .where(
      and(
        eq(courseFormVersions.id, input.formVersionId),
        eq(courseFormVersions.shopId, input.shopId),
      ),
    )
    .limit(1);
  const displayedDigest =
    forms && version
      ? courseFormDisplayDigest({
          shopId: input.shopId,
          bookingId: input.bookingId,
          formVersionId: input.formVersionId,
          body: fillCourseFormText(version.body, forms.enrollment.context),
          context: forms.enrollment.context,
        })
      : "0".repeat(64);
  return signCourseFormForLink(db, { ...input, token: issued?.token ?? "", displayedDigest });
}

export const BODY =
  "I understand the course's in-water sessions follow the instructor's plan, and I will tell the instructor before any session if anything about my health changes.";
