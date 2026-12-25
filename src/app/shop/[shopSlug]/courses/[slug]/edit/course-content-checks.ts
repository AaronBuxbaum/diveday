import { redirect } from "next/navigation";
import { safeJson } from "@/lib/platform/safe-json";
import { parseElearningCodes } from "@/lib/training/course-codes";
import {
  courseDepthPlaceholderIssues,
  readLearningMaterials,
  sanitizeFaqs,
  sanitizeLearningMaterials,
  sanitizeScheduleDays,
  splitCourseImageUrls,
} from "@/lib/training/courses";
import type {
  CourseContentValue,
  CourseExtras,
  EditedCourse,
  SavedImage,
} from "./course-content-form";

/** The hero and gallery this save leaves the course with. Refuses a failed upload or an unusable photo list. */
export function readCoursePhotos({
  base,
  course,
  formData,
  extras,
  hero,
  gallery,
}: {
  base: string;
  course: EditedCourse;
  formData: FormData;
  extras: CourseExtras;
  hero: SavedImage;
  gallery: SavedImage[];
}) {
  if (hero.failed || gallery.some((image) => image.failed)) redirect(`${base}?error=upload`);

  // Photos are managed by upload now: new files append to the gallery, and the
  // remove checkboxes drop existing ones. No pasted URLs to parse.
  const removedGallery = new Set(formData.getAll("removeGalleryUrls").map(String));
  const keptGallery = course.galleryPhotos
    .map((photo) => photo.url)
    .filter((url) => !removedGallery.has(url));
  const addedGallery = gallery
    .map((image) => image.url)
    .filter((url): url is string => Boolean(url));
  const imageUrls = splitCourseImageUrls([...keptGallery, ...addedGallery].join("\n"));
  if (imageUrls === null) redirect(`${base}?error=images`);

  // On the wire the captions still arrive as two same-length lists (one hidden
  // input per existing photo's URL, one text input for its caption) rather than
  // one input keyed by the URL, so a URL never has to survive being an HTML
  // attribute value. They are paired back up *here*, by URL and not by index,
  // and stored as one object per photo — a browser that posts the two lists
  // out of step can no longer put a caption under someone else's photo
  // (DATA-L4). A freshly-uploaded photo has no caption input yet: it starts
  // blank and falls back to the generated "{title} — photo {n}" until edited.
  const altUrls = formData.getAll("galleryAltUrls").map(String);
  const altValues = formData.getAll("galleryAltValues").map(String);
  const altByUrl = new Map(altUrls.map((url, index) => [url, altValues[index]?.trim() ?? ""]));
  const galleryPhotos = imageUrls.map((url) => ({ url, alt: altByUrl.get(url) ?? "" }));

  const { removeHero } = extras;
  const heroImageUrl = hero.url ?? (removeHero ? "" : (course.heroImageUrl ?? ""));
  // A freshly-uploaded or removed hero has no caption input on screen yet —
  // starts blank rather than carrying over the previous photo's caption.
  const heroImageAlt = hero.url || removeHero ? "" : extras.heroImageAlt;

  return { heroImageUrl, heroImageAlt, galleryPhotos };
}

/** The day-by-day plan, the FAQ, the learning materials and the pasted codes, each refused whole in that order. */
export function readCourseSections({
  base,
  course,
  value,
}: {
  base: string;
  course: EditedCourse;
  value: CourseContentValue;
}) {
  const scheduleDays = sanitizeScheduleDays(safeJson(value.scheduleDaysJson));
  if (scheduleDays === null) redirect(`${base}?error=invalid&field=scheduleDaysJson`);

  const faqs = sanitizeFaqs(safeJson(value.faqsJson));
  if (faqs === null) redirect(`${base}?error=faq-incomplete&field=faqsJson`);

  // What students work through before day 1 (ADR 20261008-course-learning-materials).
  let learningMaterials = readLearningMaterials(course.learningMaterials);
  if (value.learningMaterialsJson !== undefined) {
    const materials = sanitizeLearningMaterials(safeJson(value.learningMaterialsJson));
    if (!materials.ok) {
      redirect(
        `${base}?error=${materials.reason === "link" ? "materials-link" : "materials-incomplete"}&field=learningMaterialsJson`,
      );
    }
    learningMaterials = materials.materials;
  }

  // The pasted eLearning codes, read before anything is written: a paste with a code no agency
  // issues, or far more than one order holds, is refused whole and the form keeps what was typed.
  const pastedCodes = parseElearningCodes(value.newElearningCodes ?? "");
  if (!pastedCodes.ok) {
    redirect(
      `${base}?error=${pastedCodes.reason === "too_many" ? "codes-too-many" : "codes-too-long"}&field=newElearningCodes`,
    );
  }

  return { scheduleDays, faqs, learningMaterials, codes: pastedCodes.codes };
}

/** Depth markers, checked before anything is written. */
export function refuseBrokenDepths(
  base: string,
  value: CourseContentValue,
  sections: ReturnType<typeof readCourseSections>,
): void {
  const depthChecked: Array<[field: string, text: string]> = [
    ["summary", value.summary],
    ["overview", value.overview],
    ["durationText", value.durationText],
    ["groupSizeText", value.groupSizeText],
    ["prerequisiteNote", value.prerequisiteNote],
    ["includes", value.includes],
    ["excludes", value.excludes],
    ...sections.faqs.flatMap<[string, string]>((faq) =>
      [faq.question, faq.answer].map((faqText): [string, string] => ["faqsJson", faqText]),
    ),
    ...sections.scheduleDays.flatMap<[string, string]>((day) =>
      [day.title, ...day.items].map((scheduleText): [string, string] => [
        "scheduleDaysJson",
        scheduleText,
      ]),
    ),
    ...sections.learningMaterials.flatMap<[string, string]>((material) =>
      [material.name, material.note ?? ""].map((materialText): [string, string] => [
        "learningMaterialsJson",
        materialText,
      ]),
    ),
  ];
  const broken = depthChecked.find(
    ([, depthText]) => courseDepthPlaceholderIssues(depthText).length > 0,
  );
  if (broken) redirect(`${base}?error=depth-placeholder&field=${broken[0]}`);
}
