import { z } from "zod";
import {
  CERTIFICATION_LEVELS,
  type CertificationLevel,
} from "@/lib/certifications/certification-levels";
import { sameTemplateValue } from "@/lib/sites/template-value-comparison";
import { type CourseContent, courseFaq, courseScheduleDay } from "./courses";

/**
 * Fields that a published course template owns. Media, prices, visibility, and
 * the public slug are deliberately absent: those belong to the shop and a
 * template update must not quietly replace them.
 */
const COURSE_TEMPLATE_SYNC_FIELDS = [
  "title",
  "agency",
  "description",
  "minimumCertificationLevel",
  // Template-owned like the gate above, and never in the shop-editable list
  // below: which rung a course issues is the agency's fact.
  "certifiesLevel",
  "minimumAge",
  "isIntroCourse",
  "summary",
  "overview",
  "durationText",
  "groupSizeText",
  "prerequisiteNote",
  "includes",
  "excludes",
  "scheduleDays",
  "faqs",
] as const;

/** The prose fields where a shop may have edited the template's starting words. */
const COURSE_TEMPLATE_SHOP_EDITABLE_FIELDS = [
  "summary",
  "overview",
  "durationText",
  "groupSizeText",
  "prerequisiteNote",
  "includes",
  "excludes",
  "scheduleDays",
  "faqs",
] as const;

export type CourseTemplateField = (typeof COURSE_TEMPLATE_SYNC_FIELDS)[number];

const certificationLevelSchema = z.enum(CERTIFICATION_LEVELS).nullable();

/**
 * The JSON-safe baseline stored when a course starts following a template. `standardForms` names the
 * forms this version had (ADR 20261008-course-forms), so a sync can tell a new one; absent off a row.
 */
export const courseTemplateSnapshotShape = z.strictObject({
  title: z.string(),
  agency: z.string(),
  description: z.string(),
  minimumCertificationLevel: certificationLevelSchema,
  certifiesLevel: certificationLevelSchema,
  minimumAge: z.number().nullable(),
  isIntroCourse: z.boolean(),
  summary: z.string().nullable(),
  overview: z.string().nullable(),
  durationText: z.string().nullable(),
  groupSizeText: z.string().nullable(),
  prerequisiteNote: z.string().nullable(),
  includes: z.array(z.string()),
  excludes: z.array(z.string()),
  scheduleDays: z.array(courseScheduleDay),
  faqs: z.array(courseFaq),
  standardForms: z.array(z.string()).optional(),
});
export type CourseTemplateSnapshot = z.infer<typeof courseTemplateSnapshotShape>;

/** Structural shape accepted from the code-owned template module. */
export type CourseTemplateSource = {
  title: string;
  agency: string;
  description: string;
  minimumCertificationLevel: CertificationLevel | null;
  certifiesLevel: CertificationLevel | null;
  content: CourseContent;
  standardForms?: readonly { title: string }[];
};

/** Structural shape accepted from a database course row. */
export type CourseTemplateCourseRecord = Omit<CourseTemplateSnapshot, "description"> & {
  description: string | null;
};

export type CourseTemplateDiff = {
  field: CourseTemplateField;
  shopChanged: boolean;
  current: CourseTemplateSnapshot[CourseTemplateField];
  latest: CourseTemplateSnapshot[CourseTemplateField];
};

export type CourseTemplateUpdateMode = "preserve-shop-edits" | "replace-template-copy";

/** Convert the code-owned template into the baseline comparable to a course row. */
export function courseTemplateSnapshot(template: CourseTemplateSource): CourseTemplateSnapshot {
  return {
    title: template.title,
    agency: template.agency,
    description: template.description,
    minimumCertificationLevel: template.minimumCertificationLevel,
    certifiesLevel: template.certifiesLevel,
    minimumAge: template.content.minimumAge,
    isIntroCourse: template.content.isIntroCourse,
    summary: template.content.summary,
    overview: template.content.overview,
    durationText: template.content.durationText,
    groupSizeText: template.content.groupSizeText,
    prerequisiteNote: template.content.prerequisiteNote,
    includes: template.content.includes,
    excludes: template.content.excludes,
    scheduleDays: template.content.scheduleDays,
    faqs: template.content.faqs,
    ...(template.standardForms
      ? { standardForms: template.standardForms.map((form) => form.title) }
      : {}),
  };
}

/** Convert a database course row into the same shape without pulling the DB layer into lib. */
export function courseTemplateSnapshotFromCourse(
  course: CourseTemplateCourseRecord,
): CourseTemplateSnapshot {
  return {
    title: course.title,
    agency: course.agency,
    description: course.description ?? "",
    minimumCertificationLevel: course.minimumCertificationLevel,
    certifiesLevel: course.certifiesLevel,
    minimumAge: course.minimumAge,
    isIntroCourse: course.isIntroCourse,
    summary: course.summary,
    overview: course.overview,
    durationText: course.durationText,
    groupSizeText: course.groupSizeText,
    prerequisiteNote: course.prerequisiteNote,
    includes: course.includes,
    excludes: course.excludes,
    scheduleDays: course.scheduleDays,
    faqs: course.faqs,
  };
}

/** Parse stored JSON defensively; a malformed baseline disables syncing rather than guessing. */
export function parseCourseTemplateSnapshot(value: unknown): CourseTemplateSnapshot | null {
  const parsed = courseTemplateSnapshotShape.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Show only fields whose current shop value differs from the latest template. */
export function courseTemplateDiff(
  current: CourseTemplateSnapshot,
  baseline: CourseTemplateSnapshot,
  latest: CourseTemplateSnapshot,
): CourseTemplateDiff[] {
  return COURSE_TEMPLATE_SYNC_FIELDS.flatMap((field) => {
    const currentValue = current[field];
    const latestValue = latest[field];
    if (sameTemplateValue(currentValue, latestValue)) return [];
    return [
      {
        field,
        shopChanged: !sameTemplateValue(currentValue, baseline[field]),
        current: currentValue,
        latest: latestValue,
      },
    ];
  });
}

/**
 * Preserve shop-edited prose by comparing it to the last imported baseline.
 * Replace mode intentionally takes every template-owned field from the new
 * source. Operational fields and media are never part of this result.
 */
export function mergedCourseTemplateSnapshot(
  current: CourseTemplateSnapshot,
  baseline: CourseTemplateSnapshot,
  latest: CourseTemplateSnapshot,
  mode: CourseTemplateUpdateMode,
): CourseTemplateSnapshot {
  if (mode === "replace-template-copy") return latest;

  const next = { ...latest };
  const keepShopEdit = <K extends keyof CourseTemplateSnapshot>(field: K) => {
    if (!sameTemplateValue(current[field], baseline[field])) next[field] = current[field];
  };
  for (const field of COURSE_TEMPLATE_SHOP_EDITABLE_FIELDS) keepShopEdit(field);
  return next;
}

/** Fields that can be copied into the database without touching shop-owned media or operations. */
export function courseTemplateDatabaseFields(snapshot: CourseTemplateSnapshot) {
  return {
    title: snapshot.title,
    agency: snapshot.agency,
    description: snapshot.description || null,
    minimumCertificationLevel: snapshot.minimumCertificationLevel,
    certifiesLevel: snapshot.certifiesLevel,
    minimumAge: snapshot.minimumAge,
    isIntroCourse: snapshot.isIntroCourse,
    summary: snapshot.summary,
    overview: snapshot.overview,
    durationText: snapshot.durationText,
    groupSizeText: snapshot.groupSizeText,
    prerequisiteNote: snapshot.prerequisiteNote,
    includes: snapshot.includes,
    excludes: snapshot.excludes,
    scheduleDays: snapshot.scheduleDays,
    faqs: snapshot.faqs,
  };
}
