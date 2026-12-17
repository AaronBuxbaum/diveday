import type { TripDiveMode } from "@/lib/trips/trip-details";

/** The shape of an in-water ratio: a base, an assistant bonus, and a ceiling. */
export type CourseRatioRule = {
  /** Students one instructor may supervise before any assistant is counted. */
  baseStudentsPerInstructor: number;
  /**
   * Extra students each certified assistant adds — a Divemaster **or an
   * Assistant Instructor**, in DiveDay's role model (`inWaterCrewRole`,
   * src/lib/crew-and-boats/crew-roles.ts). Zero means assistants buy nothing.
   */
  assistantBonusPerInstructor: number;
  /** Hard per-instructor ceiling, whatever the assistant count. */
  maxStudentsPerInstructor: number;
};

/**
 * PADI's published in-water ratio for Open Water Diver training dives: 8 per
 * instructor, +2 per certified assistant, ceiling 12 (H-20260724-certification-levels-agency-rules;
 * docs/architecture/decisions/20260724-course-admission-standards.md).
 * Continuing-education courses are not modeled: their limits depend on
 * conditions the departure does not record. DSD is tighter: {@link DSD_RATIO} (HD-6).
 */
export const ENTRY_LEVEL_COURSE_RATIO: CourseRatioRule = {
  baseStudentsPerInstructor: 8,
  assistantBonusPerInstructor: 2,
  maxStudentsPerInstructor: 12,
};

/**
 * PADI's published Discover Scuba Diving ratio (Instructor Manual): 4 per
 * instructor in confined water, 2 for the open-water dive. No assistant bonus.
 */
export const DSD_RATIO = {
  confinedWaterStudentsPerInstructor: 4,
  openWaterStudentsPerInstructor: 2,
} as const;

/**
 * A no-certification taster session (`courses.is_intro_course`): the open-water
 * DSD figure, no assistant bonus. Derived from {@link DSD_RATIO} so the sourced
 * figure cannot drift. Agency-independent: the reason (zero prior water time)
 * does not depend on the logo; only the 8/+2/12 figure is PADI-scoped.
 */
export const INTRO_COURSE_RATIO: CourseRatioRule = {
  baseStudentsPerInstructor: DSD_RATIO.openWaterStudentsPerInstructor,
  assistantBonusPerInstructor: 0,
  maxStudentsPerInstructor: DSD_RATIO.openWaterStudentsPerInstructor,
};

/** An intro session in a pool (`trips.dive_mode = 'pool'`): the confined-water DSD figure, no assistant bonus. */
export const POOL_INTRO_COURSE_RATIO: CourseRatioRule = {
  baseStudentsPerInstructor: DSD_RATIO.confinedWaterStudentsPerInstructor,
  assistantBonusPerInstructor: 0,
  maxStudentsPerInstructor: DSD_RATIO.confinedWaterStudentsPerInstructor,
};

/**
 * Students a session may seat under `rule` given its assigned crew. Conservative:
 * capped at the ceiling; no instructor seats nobody (`course_unstaffed` gates that).
 */
export function courseRatioCapacity(
  rule: CourseRatioRule,
  instructorCount: number,
  assistantCount: number,
): number {
  if (instructorCount <= 0) return 0;
  const uncapped =
    instructorCount * rule.baseStudentsPerInstructor +
    assistantCount * rule.assistantBonusPerInstructor;
  return Math.min(uncapped, instructorCount * rule.maxStudentsPerInstructor);
}

/** The part of a course row that decides whether and how a session is ratio-gated. */
export type RatioCourse = {
  agency: string;
  minimumCertificationLevel: string | null;
  /** `courses.is_intro_course` — a DSD/Try Scuba taster, gated far tighter. */
  isIntroCourse: boolean;
} | null;

/** A course session as the caps read it; `poolSession` is required so no surface disagrees with the sale. */
export type CourseCrewGapCourse =
  | (NonNullable<RatioCourse> & {
      /** Confined water: moves an intro session to {@link POOL_INTRO_COURSE_RATIO}. */
      poolSession: boolean;
    })
  | null;

/**
 * `courses.agency` is plain shop-set text, so `"PADI"`, `" padi"`, and `"padi"`
 * are the same agency and a stray capital must never silently drop a safety
 * cap. Compare only through this.
 */
function normalizeAgency(agency: string): string {
  return agency.trim().toLowerCase();
}

/** A course row read as one session; every seat-counting surface builds its course through this. */
export function courseSession<C extends NonNullable<RatioCourse>>(
  course: C | null | undefined,
  diveMode: TripDiveMode,
): (C & { poolSession: boolean }) | null {
  if (!course) return null;
  return { ...course, poolSession: diveMode === "pool" };
}

/** Which of the two ratios a session carries, for callers that must word it differently. */
export type CourseRatioKind = "intro" | "entry_level";

/**
 * The one definition of "is this session ratio-gated, and under which rule", or
 * null.
 *
 * - An intro session is gated at `INTRO_COURSE_RATIO` whatever else the row
 *   says, for every agency: a mistyped minimum level must not switch the cap off.
 * - A non-intro entry-level session (no minimum level) is gated at
 *   `ENTRY_LEVEL_COURSE_RATIO`, only for PADI: a PADI number on another agency's
 *   course would be a wrong-but-confident safety control.
 * - Everything else is ungated at booking, which says nothing of the agency's ratio.
 */
export function courseRatioKind(course: RatioCourse): CourseRatioKind | null {
  if (!course) return null;
  if (course.isIntroCourse) return "intro";
  if (normalizeAgency(course.agency) !== "padi") return null;
  if (course.minimumCertificationLevel) return null;
  return "entry_level";
}

/** Only an intro session's figure depends on the water: a pool takes the confined DSD figure. */
function ratioRuleOf(kind: CourseRatioKind, poolSession: boolean): CourseRatioRule {
  if (kind === "entry_level") return ENTRY_LEVEL_COURSE_RATIO;
  return poolSession ? POOL_INTRO_COURSE_RATIO : INTRO_COURSE_RATIO;
}

/** The rule `courseRatioKind` selected, or null when the session carries none. */
export function courseRatioRule(course: CourseCrewGapCourse): CourseRatioRule | null {
  const kind = courseRatioKind(course);
  if (kind === null || course === null) return null;
  return ratioRuleOf(kind, course.poolSession);
}

/**
 * A booking cap is not evidence that a training mark may relax a level:
 * continuing-ed dives may have conditions the departure does not record, and an
 * unclassified shop course cannot claim entry-level coverage.
 */
export function trainingCourseRatioRule(
  course: {
    agency: string;
    minimumLevel: string | null;
    certifiesLevel: string | null;
    intro: boolean;
    sourceTemplateSlug?: string | null;
  } | null,
): CourseRatioRule | null {
  if (!course) return null;
  if (!course.intro && course.certifiesLevel === null) return null;
  if (course.certifiesLevel && course.certifiesLevel !== "open_water") return null;
  if (course.sourceTemplateSlug) {
    const entryTemplates = course.intro
      ? ["discover-scuba-diving", "ssi-try-scuba"]
      : ["open-water-diver", "ssi-open-water-diver", "sdi-open-water-scuba-diver"];
    if (!entryTemplates.includes(course.sourceTemplateSlug)) return null;
  }
  // A marked training dive is taken on another departure, in open water
  // whatever mode the course's own session ran in: the open-water figure.
  return courseRatioRule({
    agency: course.agency,
    minimumCertificationLevel: course.minimumLevel,
    isIntroCourse: course.intro,
    poolSession: false,
  });
}

/** Students this session's crew may seat, or null when it carries no ratio cap. */
export function courseSeatCapacity(
  course: CourseCrewGapCourse,
  instructorCount: number,
  assistantCount: number,
): number | null {
  const rule = courseRatioRule(course);
  if (!rule) return null;
  return courseRatioCapacity(rule, instructorCount, assistantCount);
}

/**
 * Whether a course session's crew falls short, and how.
 *
 * - `no_instructor`: blocks enrolment outright (`reviewManifestChange`), every agency.
 * - `over_ratio`: crew capacity fell below the booked count (day-of crew changes
 *   are unblocked, H-20260724-staff-role-reach). A nudge, never a retroactive
 *   block nor a refusal to record a crew change.
 * - `none`: adequately crewed, or not gated.
 *
 * `over_ratio` carries its `ratio`: an assistant raises the entry-level cap but
 * not the intro one, so advice to add a divemaster to a DSD session cannot work.
 */
export type CourseCrewGap =
  | { code: "none" }
  | { code: "no_instructor" }
  | {
      code: "over_ratio";
      booked: number;
      capacity: number;
      ratio: CourseRatioKind;
      /** The per-instructor ceiling measured at: 2 for an intro in open water, 4 in a pool. */
      perInstructor: number;
      remedy: CourseCrewRemedy;
    };

/**
 * Who a manager goes to find for an `over_ratio` gap: an assistant helps only
 * below the entry-level ceiling; the intro cap credits assistants nothing.
 */
export type CourseCrewRemedy = "assistant" | "instructor";

/** The one "does this course session have enough crew", shared by the trip page, staffing and Today. */
export function courseCrewGap(input: {
  course: CourseCrewGapCourse;
  instructorCount: number;
  assistantCount: number;
  booked: number;
}): CourseCrewGap {
  if (!input.course) return { code: "none" };
  if (input.instructorCount <= 0) return { code: "no_instructor" };
  const kind = courseRatioKind(input.course);
  if (kind === null) return { code: "none" };
  const rule = ratioRuleOf(kind, input.course.poolSession);
  const capacity = courseRatioCapacity(rule, input.instructorCount, input.assistantCount);
  if (input.booked > capacity) {
    const assistantsCanClose =
      rule.assistantBonusPerInstructor > 0 &&
      input.booked <= input.instructorCount * rule.maxStudentsPerInstructor;
    return {
      code: "over_ratio",
      booked: input.booked,
      capacity,
      ratio: kind,
      perInstructor: rule.maxStudentsPerInstructor,
      remedy: assistantsCanClose ? "assistant" : "instructor",
    };
  }
  return { code: "none" };
}
