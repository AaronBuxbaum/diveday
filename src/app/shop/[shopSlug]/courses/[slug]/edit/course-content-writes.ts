import type { AppDb, DbExecutor } from "@/db/client";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import { cancelUnusedCourseCodes, recordCourseCodes } from "@/db/training/course-codes";
import { editCourse } from "@/features/training/courses";
import { toIncludedRentalKinds } from "@/lib/gear/rentals";
import type { toShopCurrency } from "@/lib/money/money";
import { toCoursePersonalGear } from "@/lib/training/course-personal-gear";
import type { readCoursePhotos } from "./course-content-checks";
import {
  type CourseContentValue,
  type CourseExtras,
  centsFromAmount,
  type EditedCourse,
} from "./course-content-form";

/** Removes the unused eLearning codes when asked, then adds the pasted ones. */
export async function saveCourseCodes(
  db: DbExecutor,
  shopId: string,
  course: EditedCourse,
  value: CourseContentValue,
  codes: readonly string[],
): Promise<void> {
  if (value.removeUnusedElearningCodes === "true") {
    await cancelUnusedCourseCodes(db, { shopId, courseId: course.id });
  }
  if (codes.length > 0) {
    await recordCourseCodes(db, {
      shopId,
      courseId: course.id,
      text: codes.join("\n"),
    });
  }
}

export async function saveCourseTerms(
  db: DbExecutor,
  shopId: string,
  course: EditedCourse,
  {
    value,
    currency,
    extras,
    formData,
  }: {
    value: CourseContentValue;
    currency: ReturnType<typeof toShopCurrency>;
    extras: CourseExtras;
    formData: FormData;
  },
): Promise<void> {
  // Pricing, the nitrox answer and the included gear are the shop's own decisions rather than
  // marketing copy, but the editor saves everything in one submit, so they land
  // together with the page.
  await editCourse(db, shopId, course.id, {
    priceCents: centsFromAmount(value.price, currency),
    eLearningPriceCents: centsFromAmount(value.eLearningPrice, currency),
    privatePriceCents: centsFromAmount(value.privatePrice, currency),
    nitroxCompatible: extras.nitroxCompatible,
    // The kinds only count while "gear included" is ticked: unticking it
    // hides the boxes, and a hidden tick is not the shop's answer.
    includedRentalKinds: extras.gearIncluded
      ? toIncludedRentalKinds(formData.getAll("includedRentalKind"))
      : [],
    includedPersonalGear: extras.gearIncluded
      ? toCoursePersonalGear(formData.getAll("includedPersonalGear"))
      : [],
  });
}

export async function dropSupersededPhotos(
  db: AppDb,
  shopId: string,
  course: EditedCourse,
  photos: ReturnType<typeof readCoursePhotos>,
): Promise<void> {
  // Once the content row is durably saved, any photo it no longer references
  // (replaced hero, removed gallery photo) is queued for provider deletion —
  // never blocked on storage, retried/owner-visible if it fails (CR-012).
  const supersededUrls = [
    ...(course.heroImageUrl && course.heroImageUrl !== photos.heroImageUrl
      ? [course.heroImageUrl]
      : []),
    ...course.galleryPhotos
      .map((photo) => photo.url)
      .filter((url) => !photos.galleryPhotos.some((photo) => photo.url === url)),
  ];
  for (const url of supersededUrls) {
    await queueAndAttemptMediaDeletion(db, {
      shopId,
      kind: "course_photo",
      url,
    });
  }
}
