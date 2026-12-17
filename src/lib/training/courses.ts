import { z } from "zod";
import type { OrderLineItemKind } from "@/db/schema";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { cachedFormatter } from "@/lib/time/intl-cache";
import {
  LEARNING_MATERIAL_LIMITS,
  MAX_FAQS,
  MAX_LEARNING_MATERIALS,
  MAX_SCHEDULE_DAY_ITEMS,
  MAX_SCHEDULE_DAYS,
} from "./course-limits";

/**
 * A course's agency canonicalised (`" PADI "` = `"padi"`), the twin of the roster query's
 * `lower(trim(agency))` (ADR 20260827-the-shops-shelves). A proper noun, upper-cased, never translated.
 */
export function canonicalAgency(agency: string): string {
  return agency.trim().toLowerCase();
}

/**
 * One block of a course's day plan; `startTime`/`endTime` are "HH:mm" wall clock (nothing schedules
 * against them), `timeNote` the fallback for a day with no fixed clock.
 */
export type CourseScheduleDay = {
  title: string;
  startTime?: string;
  endTime?: string;
  timeNote?: string;
  /** The shop-authored meeting place for this day of the course outline. */
  meetingPlace?: string;
  items: string[];
};

/** A full run may use its authored outline; a partial session has no day mapping. */
export function courseDaysForMeetings(
  days: readonly CourseScheduleDay[],
  meetingCount: number,
): readonly CourseScheduleDay[] {
  return days.length === meetingCount ? days : [];
}

const CLOCK_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function formatClockTime(value: string, locale: string): string | null {
  if (!CLOCK_TIME_RE.test(value)) return null;
  const [hours, minutes] = value.split(":").map(Number);
  // A dateless wall-clock time: a fixed UTC reference date, only the locale varies.
  const reference = new Date(Date.UTC(2000, 0, 1, hours, minutes));
  return cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(reference);
}

/** The day's displayed hours: a real clock range, a single clock time, the free-text note, or nothing. */
export function formatScheduleDayTime(
  day: CourseScheduleDay,
  locale = "en-US",
): string | undefined {
  const start = day.startTime ? formatClockTime(day.startTime, locale) : null;
  const end = day.endTime ? formatClockTime(day.endTime, locale) : null;
  if (start && end) return `${start} – ${end}`;
  if (start) return start;
  return day.timeNote?.trim() || undefined;
}

export {
  LEARNING_MATERIAL_LIMITS,
  MAX_FAQS,
  MAX_LEARNING_MATERIALS,
} from "./course-limits";

const faqInputSchema = z.object({
  question: z.string().max(200).optional().default(""),
  answer: z.string().max(1200).optional().default(""),
});

const scheduleDayInputSchema = z.object({
  title: z.string().max(160).optional().default(""),
  startTime: z.string().max(5).optional().default(""),
  endTime: z.string().max(5).optional().default(""),
  timeNote: z.string().max(120).optional().default(""),
  meetingPlace: z.string().max(240).optional().default(""),
  items: z.array(z.string().max(200)).max(MAX_SCHEDULE_DAY_ITEMS).optional().default([]),
});

/**
 * Normalizes the day-by-day editor's JSON: blank days drop; a day with content but no title fails the
 * save. Null on malformed input.
 */
export function sanitizeScheduleDays(raw: unknown): CourseScheduleDay[] | null {
  const parsedArray = z.array(scheduleDayInputSchema).max(MAX_SCHEDULE_DAYS).safeParse(raw);
  if (!parsedArray.success) return null;

  const days: CourseScheduleDay[] = [];
  for (const entry of parsedArray.data) {
    const title = entry.title.trim();
    const items = entry.items.map((item) => item.trim()).filter(Boolean);
    const startTime = CLOCK_TIME_RE.test(entry.startTime) ? entry.startTime : undefined;
    const endTime = CLOCK_TIME_RE.test(entry.endTime) ? entry.endTime : undefined;
    const timeNote = entry.timeNote.trim();
    const meetingPlace = entry.meetingPlace.trim();

    const isBlank =
      !title && !startTime && !endTime && !timeNote && !meetingPlace && items.length === 0;
    if (isBlank) continue;
    if (!title) return null;

    days.push({
      title,
      ...(startTime ? { startTime } : {}),
      ...(endTime ? { endTime } : {}),
      ...(timeNote ? { timeNote } : {}),
      ...(meetingPlace ? { meetingPlace } : {}),
      items,
    });
  }
  return days;
}

/** A published depth limit as a metric/imperial pair, never a conversion; `courseDepths.test.ts` keeps it in step with `DepthCeiling`. */
export type CourseDepth = { meters: number; feet: number };

/** Course prose field lengths, shared with the templates that seed them (`src/content/course-templates.test.ts` asserts they fit). */
export const COURSE_CONTENT_LIMITS = {
  summary: 200,
  overview: 6_000,
  durationText: 120,
  groupSizeText: 120,
  prerequisiteNote: 600,
  includes: 2_000,
  excludes: 2_000,
  scheduleDaysJson: 20_000,
  faqsJson: 30_000,
  learningMaterialsJson: 8_000,
} as const;

/** The only depths a placeholder may name: a lookup into the agency table, never a conversion (18 m is 60 ft, not 59). */
export const COURSE_DEPTHS: readonly CourseDepth[] = [
  { meters: 12, feet: 40 },
  { meters: 18, feet: 60 },
  { meters: 21, feet: 70 },
  { meters: 30, feet: 100 },
  { meters: 40, feet: 130 },
];

const COURSE_DEPTH_BY_METERS = new Map(COURSE_DEPTHS.map((depth) => [depth.meters, depth]));

/**
 * The placeholder grammar: `{depth18}` → "18 meters" / "60 feet"; `{depth18n}` → the bare number. Not
 * ICU: shop prose with a stray brace would be swallowed by `onError`. This scanner leaves the rest verbatim.
 */
const DEPTH_PLACEHOLDER = /\{depth(\d{1,3})(n?)\}/g;

/** Anything brace-wrapped aiming at a depth placeholder, wider than {@link DEPTH_PLACEHOLDER} to catch typos at save. */
const DEPTH_PLACEHOLDER_ATTEMPT = /\{[^{}]*\}/g;
const LOOKS_LIKE_DEPTH = /^\s*depth/i;
/** A `{` that never closes, and a `}` whose `{` was deleted — both directions of a half-edit. */
const UNCLOSED_ATTEMPT = /\{\s*depth\s*\d{0,3}\s*[a-z]{0,3}/i;
const UNOPENED_ATTEMPT = /depth\s*\d{1,3}\s*n?\s*\}/i;

export type CourseDepthPlaceholderIssue = {
  /** The offending text as typed, for a log line — never for interpolation into copy. */
  token: string;
  /** `malformed`: not the grammar. `unknown`: well-formed, but not a standard depth. */
  reason: "malformed" | "unknown";
};

/** Every broken depth placeholder in a string; removing one is prose, not an issue. */
export function courseDepthPlaceholderIssues(text: string): CourseDepthPlaceholderIssue[] {
  const issues: CourseDepthPlaceholderIssue[] = [];
  for (const match of text.matchAll(DEPTH_PLACEHOLDER_ATTEMPT)) {
    const inner = match[0].slice(1, -1);
    if (!LOOKS_LIKE_DEPTH.test(inner)) continue; // not aimed at us; leave it alone
    const strict = /^depth(\d{1,3})(n?)$/.exec(inner);
    if (!strict) {
      issues.push({ token: match[0], reason: "malformed" });
      continue;
    }
    if (!COURSE_DEPTH_BY_METERS.has(Number(strict[1]))) {
      issues.push({ token: match[0], reason: "unknown" });
    }
  }
  // Balanced groups are accounted for above; what is left is a lost brace.
  const remainder = text.replace(DEPTH_PLACEHOLDER_ATTEMPT, " ");
  const lostBrace = UNCLOSED_ATTEMPT.exec(remainder) ?? UNOPENED_ATTEMPT.exec(remainder);
  if (lostBrace) issues.push({ token: lostBrace[0].trim(), reason: "malformed" });
  return issues;
}

/** How the caller turns one standard depth into words. Kept out of src/lib: the unit word is copy. */
export type CourseDepthFormat = {
  unit: DepthUnit;
  /** The already-localized "18 meters" / "60 feet" for a value in `unit`. */
  withUnit: (value: number) => string;
};

/** Course prose with depth placeholders resolved; total, leaving unrecognised placeholders verbatim. */
export function resolveCourseDepths(text: string, format: CourseDepthFormat): string {
  return text.replace(DEPTH_PLACEHOLDER, (whole, meters: string, bare: string) => {
    const depth = COURSE_DEPTH_BY_METERS.get(Number(meters));
    if (!depth) return whole;
    const value = format.unit === "feet" ? depth.feet : depth.meters;
    return bare ? String(value) : format.withUnit(value);
  });
}

function resolveOptional(text: string | null, format: CourseDepthFormat): string | null {
  return text === null ? null : resolveCourseDepths(text, format);
}

/** The prose half of a course resolved, once per page; the staff editor edits the source and never calls it. */
export function resolveCourseContentDepths<
  T extends CourseContent & { description?: string | null },
>(content: T, format: CourseDepthFormat): T {
  // Generic so a caller gets the whole row back; the cast is the price of spreading a generic.
  return {
    ...content,
    // The staff-picker blurb, which JSON-LD falls back to when there is no
    // summary (src/lib/public-site/structured-data.ts) — so it can reach a diver too.
    ...(content.description === undefined
      ? {}
      : { description: resolveOptional(content.description, format) }),
    summary: resolveOptional(content.summary, format),
    overview: resolveOptional(content.overview, format),
    durationText: resolveOptional(content.durationText, format),
    groupSizeText: resolveOptional(content.groupSizeText, format),
    prerequisiteNote: resolveOptional(content.prerequisiteNote, format),
    includes: content.includes.map((item) => resolveCourseDepths(item, format)),
    excludes: content.excludes.map((item) => resolveCourseDepths(item, format)),
    scheduleDays: content.scheduleDays.map((day) => ({
      ...day,
      title: resolveCourseDepths(day.title, format),
      items: day.items.map((item) => resolveCourseDepths(item, format)),
    })),
    faqs: content.faqs.map((faq) => ({
      question: resolveCourseDepths(faq.question, format),
      answer: resolveCourseDepths(faq.answer, format),
    })),
    learningMaterials: content.learningMaterials.map((material) => ({
      ...material,
      name: resolveCourseDepths(material.name, format),
      ...(material.note ? { note: resolveCourseDepths(material.note, format) } : {}),
    })),
  } as T;
}

export type CourseFaq = { question: string; answer: string };

/**
 * One thing a student works through before day one (ADR 20261008-course-learning-materials): a link the
 * shop pasted; nothing claims enrolment (H-20261007-request-supported-c-card). Optional keys are omitted.
 */
export type CourseLearningMaterial = {
  name: string;
  /** An `https:` link, always — it lands in an email and on a page a diver taps. */
  url?: string;
  /** One short line: "Finish before day 1", "Bring it to the pool". */
  note?: string;
};

const learningMaterialInputSchema = z.object({
  name: z.string().max(LEARNING_MATERIAL_LIMITS.name).optional().default(""),
  url: z.string().max(LEARNING_MATERIAL_LIMITS.url).optional().default(""),
  note: z.string().max(LEARNING_MATERIAL_LIMITS.note).optional().default(""),
});

/** Whether a link may be sent to a diver: absolute `https:` with a host and no credentials; never upgraded. */
export function isLearningMaterialLink(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname.length > 0 &&
    !parsed.username &&
    !parsed.password
  );
}

export type LearningMaterialsParse =
  | { ok: true; materials: CourseLearningMaterial[] }
  /** `invalid`: not the editor's shape, or a link or note with no name. `link`: a link that is not https. */
  | { ok: false; reason: "invalid" | "link" };

/** Normalizes the materials editor's JSON like `sanitizeFaqs`; a non-`https:` link is refused and said apart. */
export function sanitizeLearningMaterials(raw: unknown): LearningMaterialsParse {
  const parsed = z.array(learningMaterialInputSchema).max(MAX_LEARNING_MATERIALS).safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };

  const materials: CourseLearningMaterial[] = [];
  for (const entry of parsed.data) {
    const name = entry.name.trim();
    const url = entry.url.trim();
    const note = entry.note.trim();
    if (!name && !url && !note) continue;
    if (!name) return { ok: false, reason: "invalid" };
    if (url && !isLearningMaterialLink(url)) return { ok: false, reason: "link" };
    materials.push({ name, ...(url ? { url } : {}), ...(note ? { note } : {}) });
  }
  return { ok: true, materials };
}

/** The stored column read defensively: a row with an unsafe link keeps its name and loses the link. */
export function readLearningMaterials(value: unknown): CourseLearningMaterial[] {
  if (!Array.isArray(value)) return [];
  const materials: CourseLearningMaterial[] = [];
  for (const entry of value.slice(0, MAX_LEARNING_MATERIALS)) {
    const parsed = learningMaterialInputSchema.safeParse(entry);
    if (!parsed.success) continue;
    const name = parsed.data.name.trim();
    if (!name) continue;
    const url = parsed.data.url.trim();
    const note = parsed.data.note.trim();
    materials.push({
      name,
      ...(url && isLearningMaterialLink(url) ? { url } : {}),
      ...(note ? { note } : {}),
    });
  }
  return materials;
}

/** One gallery photo and its own caption, so captions cannot slide; `alt` "" means none yet (`resolveImageAlt`). */
export type CourseGalleryPhoto = {
  url: string;
  alt: string;
};

/** A course's marketing surface: render-only fields; operational ones live on the row. */
export type CourseContent = {
  summary: string | null;
  overview: string | null;
  heroImageUrl: string | null;
  /** Staff-authored alt text for the hero photo; blank falls back to a generated caption. */
  heroImageAlt: string | null;
  /** The gallery, each photo carrying its own caption — never two parallel arrays (DATA-L4). */
  galleryPhotos: CourseGalleryPhoto[];
  durationText: string | null;
  groupSizeText: string | null;
  minimumAge: number | null;
  prerequisiteNote: string | null;
  includes: string[];
  excludes: string[];
  scheduleDays: CourseScheduleDay[];
  faqs: CourseFaq[];
  /** Pre-course materials (ADR 20261008-course-learning-materials): a template seeds them once, never syncs. */
  learningMaterials: CourseLearningMaterial[];
  /** A no-certification-required taster session (Discover Scuba, Try Scuba, …). */
  isIntroCourse: boolean;
};

/** Route segments under `/shop/[slug]/courses/` that are staff pages, not course slugs; slug minting refuses these words. */
const RESERVED_COURSE_SEGMENTS = new Set(["catalog", "new", "follow-up"]);

/** A course URL segment; title collisions are caught by the (shop_id, slug) unique index. */
export function courseSlug(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  if (!slug) return "course";
  return RESERVED_COURSE_SEGMENTS.has(slug) ? `${slug}-course` : slug;
}

/** One trimmed item per line; blank lines dropped. */
export function parseLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Normalizes the FAQ editor's JSON like `sanitizeScheduleDays`: blank pairs drop, half-filled fail. Null on malformed. */
export function sanitizeFaqs(raw: unknown): CourseFaq[] | null {
  const parsed = z.array(faqInputSchema).max(MAX_FAQS).safeParse(raw);
  if (!parsed.success) return null;

  const faqs: CourseFaq[] = [];
  for (const entry of parsed.data) {
    const question = entry.question.trim();
    const answer = entry.answer.trim();
    if (!question && !answer) continue;
    if (!question || !answer) return null;
    faqs.push({ question, answer });
  }
  return faqs;
}

/** A staff caption, or the caller's localized fallback. */
export function resolveImageAlt(caption: string | null | undefined, fallback: string): string {
  const trimmed = caption?.trim();
  return trimmed ? trimmed : fallback;
}

const MAX_COURSE_IMAGES = 8;

/** Gallery links, one per line; root-relative paths allowed for bundled template art. */
export function splitCourseImageUrls(value: string): string[] {
  const urls = [...new Set(parseLines(value))];
  if (urls.length > MAX_COURSE_IMAGES) throw new Error("Choose up to eight images.");
  for (const url of urls) {
    if (url.startsWith("/")) continue;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Each image must be a complete HTTP(S) link or a /path.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Each image must be a complete HTTP(S) link or a /path.");
    }
  }
  return urls;
}

/**
 * A course invoices as two lines, instruction and e-learning, so either can be dropped or refunded
 * alone; the advertised price is their sum.
 */
export type CourseCharge = {
  kind: Extract<OrderLineItemKind, "course_fee" | "e_learning_fee">;
  /** The course title, a proper noun; the surrounding words are the caller's (ADR 20260731-domain-layer-copy-leaks). */
  courseTitle: string;
  /** An integer count of the shop currency's minor unit (docs ADR 20260731-shop-currency). */
  amountCents: number;
};

export type CoursePricing = {
  title: string;
  priceCents: number | null;
  eLearningPriceCents: number | null;
};

/** The invoice lines for one enrollment as parts, priced items only; the form composes the words. */
export function courseCharges(course: CoursePricing): CourseCharge[] {
  const charges: CourseCharge[] = [];
  if (course.priceCents !== null) {
    charges.push({
      kind: "course_fee",
      courseTitle: course.title,
      amountCents: course.priceCents,
    });
  }
  if (course.eLearningPriceCents !== null) {
    charges.push({
      kind: "e_learning_fee",
      courseTitle: course.title,
      amountCents: course.eLearningPriceCents,
    });
  }
  return charges;
}

/** One prefilled order line as parts; the form composes the editable description. */
export type BookingInvoiceLine =
  | {
      kind: Extract<OrderLineItemKind, "course_fee" | "e_learning_fee">;
      courseTitle: string;
      amountCents: number | null;
    }
  | {
      kind: Extract<OrderLineItemKind, "trip_fee">;
      tripTitle: string;
      amountCents: number | null;
    };

/** An order form's starting lines for a booking: a course's pair, else a trip fee (null when unpriced). */
export function bookingInvoiceLines(booking: {
  trip: { title: string; priceCents: number | null };
  course: CoursePricing | null;
}): BookingInvoiceLine[] {
  if (booking.course) {
    // The trip's own price stands in when the catalog entry is unpriced, so a
    // shop that prices per session is not forced through the catalog first.
    const charges = courseCharges({
      ...booking.course,
      priceCents: booking.course.priceCents ?? booking.trip.priceCents,
    });
    if (charges.length > 0) return charges;
  }
  return [
    { kind: "trip_fee", tripTitle: booking.trip.title, amountCents: booking.trip.priceCents },
  ];
}

/** The per-diver checkout amount; null means unpriced and no checkout, never a $0 charge. */
export function perDiverBookingPriceCents(
  trip: { priceCents: number | null },
  course: CoursePricing | null,
): number | null {
  if (course) {
    const total = courseTotalCents({
      ...course,
      priceCents: course.priceCents ?? trip.priceCents,
    });
    if (total !== null) return total;
  }
  return trip.priceCents;
}

/** One payment, both lines, or null when the course is unpriced. */
export function courseTotalCents(course: CoursePricing): number | null {
  const charges = courseCharges(course);
  if (charges.length === 0) return null;
  return charges.reduce((sum, charge) => sum + charge.amountCents, 0);
}

/** Whether a session can certify from its roster; the certify action refuses intro sessions itself (`courseCertifiesOnTrip`). */
export function courseCertifiesStudents(course: { isIntroCourse: boolean } | null): boolean {
  return course !== null && !course.isIntroCourse;
}
