import { z } from "zod";
import { checkbox, formValue, text, trimmedText } from "@/features/platform/form-parse";
import type { getCourseBySlug } from "@/features/training/courses";
import { majorToMinor, maxPriceMajor } from "@/lib/money/money";
import { storeCourseImage } from "@/lib/platform/storage";
import { COURSE_CONTENT_LIMITS } from "@/lib/training/courses";

export type EditedCourse = NonNullable<Awaited<ReturnType<typeof getCourseBySlug>>>;

/** A typed price, empty meaning "not priced". */
const moneyFor = (currency: string) =>
  z.union([z.literal(""), z.coerce.number().nonnegative().max(maxPriceMajor(currency))]);
/** A price a shop typed → stored minor units, empty meaning "not priced". */
export const centsFromAmount = (value: number | "", currency: string) =>
  value === "" ? null : majorToMinor(value, currency);

/**
 * The course page saves as one document: the prose a diver reads, the photos, and the two prices.
 */
export const contentSchemaFor = (currency: string) =>
  z.object({
    // Lengths come from COURSE_CONTENT_LIMITS, which the published templates
    // are tested against — a ceiling the seeded content violates is one that
    // only ever fires on words the shop never wrote (ADR 20260814-course-depth-markers's
    // sibling lesson: Wreck Diver's 510-character note could not be saved at all).
    summary: z.string().trim().max(COURSE_CONTENT_LIMITS.summary),
    overview: z.string().trim().max(COURSE_CONTENT_LIMITS.overview),
    durationText: z.string().trim().max(COURSE_CONTENT_LIMITS.durationText),
    groupSizeText: z.string().trim().max(COURSE_CONTENT_LIMITS.groupSizeText),
    prerequisiteNote: z.string().trim().max(COURSE_CONTENT_LIMITS.prerequisiteNote),
    includes: z.string().max(COURSE_CONTENT_LIMITS.includes),
    excludes: z.string().max(COURSE_CONTENT_LIMITS.excludes),
    scheduleDaysJson: z.string().max(COURSE_CONTENT_LIMITS.scheduleDaysJson),
    faqsJson: z.string().max(COURSE_CONTENT_LIMITS.faqsJson),
    // Optional on the wire: a page rendered by the release before this section existed posts no
    // field, and that is "no materials typed", never a refusal (AGENTS.md's expand/contract rule).
    learningMaterialsJson: z.string().max(COURSE_CONTENT_LIMITS.learningMaterialsJson).optional(),
    // The eLearning codes pasted this time (ADR 20261120-course-elearning-codes); absent or blank adds none.
    newElearningCodes: z.string().max(20_000).optional(),
    // Remove the unused codes first (a mistaken paste); handed-out codes stay.
    removeUnusedElearningCodes: z.string().optional(),
    price: moneyFor(currency),
    eLearningPrice: moneyFor(currency),
    privatePrice: moneyFor(currency),
  });

/**
 * The course form's photo, concurrency and nitrox fields, read as
 * `FormData.get` read them; `contentSchemaFor` holds the words and prices.
 */
export const courseExtrasForm = z.object({
  heroImageFile: formValue(),
  removeHero: checkbox("true"),
  heroImageAlt: trimmedText(),
  expectedVersion: text(),
  nitroxCompatible: checkbox("true"),
  gearIncluded: checkbox("true"),
});

export type CourseContentValue = z.infer<ReturnType<typeof contentSchemaFor>>;
export type CourseExtras = z.infer<typeof courseExtrasForm>;

/** Upload one picked file; an empty file input is "no change", not a failure. */
export async function uploadImage(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || file.size === 0) return { url: undefined };
  const stored = await storeCourseImage({
    filename: file.name,
    contentType: file.type,
    bytes: await file.arrayBuffer(),
  });
  return stored.status === "stored" ? { url: stored.url } : { failed: true as const };
}

export type SavedImage = Awaited<ReturnType<typeof uploadImage>>;
