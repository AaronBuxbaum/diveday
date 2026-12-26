import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  courseFormRequirements,
  courseForms,
  courseFormVersions,
  courses,
  shops,
  trips,
} from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  courseFormAwaitingText,
  normalizeCourseFormText,
  type RequiredCourseForm,
} from "@/lib/training/course-forms";
import { listCourseForms } from "./course-forms";

/** The live form ids a course requires, in order. */
export async function listCourseFormRequirements(
  db: DbExecutor,
  shopId: string,
  courseId: string,
): Promise<string[]> {
  const rows = await db
    .select({ formId: courseFormRequirements.formId })
    .from(courseFormRequirements)
    .innerJoin(courseForms, eq(courseForms.id, courseFormRequirements.formId))
    .where(
      and(
        eq(courseFormRequirements.shopId, shopId),
        eq(courseFormRequirements.courseId, courseId),
        isNull(courseFormRequirements.deletedAt),
        eq(courseForms.shopId, shopId),
        isNull(courseForms.deletedAt),
      ),
    )
    .orderBy(
      asc(courseFormRequirements.position),
      ...unshownOrder(asc(courseFormRequirements.createdAt), asc(courseFormRequirements.id)),
    );
  return rows.map((row) => row.formId);
}

export async function listCourseFormAgeBounds(
  db: DbExecutor,
  shopId: string,
  courseId: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      formId: courseFormRequirements.formId,
      maxAgeYears: courseFormRequirements.maxAgeYears,
    })
    .from(courseFormRequirements)
    .where(
      and(
        eq(courseFormRequirements.shopId, shopId),
        eq(courseFormRequirements.courseId, courseId),
        isNull(courseFormRequirements.deletedAt),
      ),
    );
  return new Map(
    rows.flatMap((row) =>
      row.maxAgeYears === null ? [] : [[row.formId, row.maxAgeYears] as const],
    ),
  );
}

/** The age bounds a course form requirement may carry: a child's age, never zero. */
export const COURSE_FORM_MAX_AGE_MIN = 1;

export const COURSE_FORM_MAX_AGE_MAX = 120;

/** Whether a forms list would be refused (bad bound, foreign id, bound on medical screening), asked before any write. */
export async function courseFormListRefusal(
  db: DbExecutor,
  shopId: string,
  formIds: readonly string[],
  bounds: ReadonlyMap<string, number> | undefined,
): Promise<"unknown_form" | "invalid_age" | "medical_bound" | null> {
  if (
    bounds &&
    [...bounds.values()].some(
      (age) =>
        !Number.isInteger(age) || age < COURSE_FORM_MAX_AGE_MIN || age > COURSE_FORM_MAX_AGE_MAX,
    )
  ) {
    return "invalid_age";
  }
  const ids = [...new Set(formIds)];
  if (ids.length === 0) return null;
  const live = await db
    .select({ id: courseForms.id, medicalScreening: courseForms.medicalScreening })
    .from(courseForms)
    .where(
      and(
        eq(courseForms.shopId, shopId),
        inArray(courseForms.id, ids),
        isNull(courseForms.deletedAt),
      ),
    );
  if (live.length !== ids.length) return "unknown_form";
  if (live.some((form) => form.medicalScreening && bounds?.has(form.id))) return "medical_bound";
  return null;
}

/**
 * Set a course's forms in order; a foreign id refuses the whole list. `maxAgeYears` is the whole answer for every
 * listed form. Asking fewer students (drop, new bound, lower bound) needs `mayNarrow`
 * (`canPerson(…, "manageWaiverTemplates")`); asking more stays open.
 */
export async function setCourseFormRequirements(
  db: DbExecutor,
  input: {
    shopId: string;
    courseId: string;
    formIds: readonly string[];
    maxAgeYears?: ReadonlyMap<string, number>;
    /** Whether this writer may ask fewer students (drop a form, add or lower a bound). */
    mayNarrow: boolean;
    now?: Date;
  },
): Promise<
  | { ok: true }
  | {
      ok: false;
      reason: "not_found" | "unknown_form" | "invalid_age" | "medical_bound" | "not_authorized";
    }
> {
  const now = input.now ?? nowDate();
  const formIds = [...new Set(input.formIds)];
  const bounds = input.maxAgeYears;
  const boundOf = (formId: string) => (bounds ? { maxAgeYears: bounds.get(formId) ?? null } : {});
  return db.transaction(async (tx) => {
    const [course] = await tx
      .select({ id: courses.id })
      .from(courses)
      .where(and(eq(courses.id, input.courseId), eq(courses.shopId, input.shopId)))
      .for("update");
    if (!course) return { ok: false, reason: "not_found" } as const;
    const refused = await courseFormListRefusal(tx, input.shopId, formIds, bounds);
    if (refused) return { ok: false, reason: refused } as const;
    const existing = await tx
      .select({
        id: courseFormRequirements.id,
        formId: courseFormRequirements.formId,
        maxAgeYears: courseFormRequirements.maxAgeYears,
      })
      .from(courseFormRequirements)
      .where(
        and(
          eq(courseFormRequirements.shopId, input.shopId),
          eq(courseFormRequirements.courseId, course.id),
          isNull(courseFormRequirements.deletedAt),
        ),
      );
    const keep = new Set(formIds);
    const dropped = existing.filter((row) => !keep.has(row.formId)).map((row) => row.id);
    if (!input.mayNarrow) {
      const narrows = existing.some((row) => {
        if (!keep.has(row.formId)) return true;
        if (!bounds) return false;
        const next = bounds.get(row.formId);
        return next !== undefined && (row.maxAgeYears === null || next < row.maxAgeYears);
      });
      if (narrows) return { ok: false, reason: "not_authorized" } as const;
    }
    if (dropped.length > 0) {
      await tx
        .update(courseFormRequirements)
        .set({ deletedAt: now })
        .where(inArray(courseFormRequirements.id, dropped));
    }
    const byForm = new Map(existing.map((row) => [row.formId, row.id]));
    for (const [position, formId] of formIds.entries()) {
      const id = byForm.get(formId);
      if (id) {
        await tx
          .update(courseFormRequirements)
          .set({ position, ...boundOf(formId) })
          .where(eq(courseFormRequirements.id, id));
      } else {
        await tx.insert(courseFormRequirements).values({
          shopId: input.shopId,
          courseId: course.id,
          formId,
          position,
          ...boundOf(formId),
        });
      }
    }
    return { ok: true } as const;
  });
}

/**
 * Set up a template's standard forms for a course (ADR 20261008-course-forms): titles only, never the agency's words
 * (H-20261007-request-supported-c-card). Reuses forms by title; never removes, reorders, or re-adds one the shop
 * took off (`offeredBefore`). Empty forms ask nobody. Locks the shop `for no key update` (see self-declared-cards.ts).
 */
export async function attachStandardCourseForms(
  db: DbExecutor,
  input: {
    shopId: string;
    courseId: string;
    titles: readonly string[];
    offeredBefore?: readonly string[];
    /** The template's age bound by title, set only on requirements this attaches. */
    maxAgeByTitle?: ReadonlyMap<string, number>;
  },
): Promise<{ created: number; attached: number }> {
  const titleKey = (title: string) => normalizeCourseFormText(title).toLocaleLowerCase("en-US");
  const boundByTitle = new Map(
    [...(input.maxAgeByTitle ?? new Map<string, number>())].map(([title, age]) => [
      titleKey(title),
      age,
    ]),
  );
  const offeredBefore = new Set((input.offeredBefore ?? []).map(titleKey));
  const titles = [...new Set(input.titles.map(normalizeCourseFormText))].filter(
    (title) => title !== "" && !offeredBefore.has(titleKey(title)),
  );
  if (titles.length === 0) return { created: 0, attached: 0 };
  const [shop] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(eq(shops.id, input.shopId))
    .for("no key update");
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.id, input.courseId), eq(courses.shopId, input.shopId)));
  if (!shop || !course) return { created: 0, attached: 0 };

  const shopForms = await listCourseForms(db, input.shopId);
  const formByTitle = new Map(shopForms.map((form) => [titleKey(form.title), form.id]));
  // A medical statement is everyone's: no template bound lands on one (G3).
  const medicalForms = new Set(
    shopForms.filter((form) => form.medicalScreening).map((form) => form.id),
  );
  const current = await db
    .select({
      id: courseFormRequirements.id,
      formId: courseFormRequirements.formId,
      position: courseFormRequirements.position,
      maxAgeYears: courseFormRequirements.maxAgeYears,
    })
    .from(courseFormRequirements)
    .where(
      and(
        eq(courseFormRequirements.shopId, input.shopId),
        eq(courseFormRequirements.courseId, course.id),
        isNull(courseFormRequirements.deletedAt),
      ),
    );
  const required = new Set(current.map((row) => row.formId));
  // Every form this course ever listed and the shop took off: the shop's no.
  const declined = new Set(
    (
      await db
        .select({ formId: courseFormRequirements.formId })
        .from(courseFormRequirements)
        .where(
          and(
            eq(courseFormRequirements.shopId, input.shopId),
            eq(courseFormRequirements.courseId, course.id),
            isNotNull(courseFormRequirements.deletedAt),
          ),
        )
    ).map((row) => row.formId),
  );
  let position = current.reduce((max, row) => Math.max(max, row.position + 1), 0);
  let created = 0;
  let attached = 0;
  // One `now()` per transaction, so each new form is stamped a millisecond later to keep the course's order.
  const [newest] = await db
    .select({ createdAt: courseForms.createdAt })
    .from(courseForms)
    .where(eq(courseForms.shopId, input.shopId))
    .orderBy(...unshownOrder(desc(courseForms.createdAt), desc(courseForms.id)))
    .limit(1);
  let stamp = Math.max(nowDate().getTime(), (newest?.createdAt.getTime() ?? 0) + 1);
  for (const title of titles) {
    let formId = formByTitle.get(titleKey(title));
    if (!formId) {
      const form = firstRow(
        await db
          .insert(courseForms)
          .values({ shopId: input.shopId, createdAt: new Date(stamp++) })
          .returning({ id: courseForms.id }),
        "the standard course form just added",
      );
      await db.insert(courseFormVersions).values({
        shopId: input.shopId,
        formId: form.id,
        version: 1,
        title,
        body: "",
        createdByPersonId: null,
      });
      formId = form.id;
      formByTitle.set(titleKey(title), formId);
      created += 1;
    }
    const bound = medicalForms.has(formId) ? undefined : boundByTitle.get(titleKey(title));
    if (required.has(formId)) {
      // Asked of everyone already, and the template, new in this version, names an age
      // for it: the agency's bound applies. A shop's own age on it stands.
      const row = current.find((entry) => entry.formId === formId);
      if (bound !== undefined && row && row.maxAgeYears === null) {
        await db
          .update(courseFormRequirements)
          .set({ maxAgeYears: bound })
          .where(eq(courseFormRequirements.id, row.id));
      }
      continue;
    }
    if (declined.has(formId)) continue;
    await db.insert(courseFormRequirements).values({
      shopId: input.shopId,
      courseId: course.id,
      formId,
      position,
      maxAgeYears: bound ?? null,
    });
    required.add(formId);
    position += 1;
    attached += 1;
  }
  return { created, attached };
}

/** Forms awaiting the shop's text, by course; read by the paste prompt, never by readiness. */
export async function courseFormsAwaitingTextByCourse(
  db: DbExecutor,
  shopId: string,
  courseIds: readonly string[],
): Promise<Map<string, { formId: string; title: string }[]>> {
  const result = new Map<string, { formId: string; title: string }[]>();
  if (courseIds.length === 0) return result;
  const rows = await db
    .select({
      courseId: courseFormRequirements.courseId,
      formId: courseForms.id,
      title: courseFormVersions.title,
      body: courseFormVersions.body,
    })
    .from(courseFormRequirements)
    .innerJoin(courseForms, eq(courseForms.id, courseFormRequirements.formId))
    .innerJoin(courseFormVersions, eq(courseFormVersions.formId, courseForms.id))
    .where(
      and(
        eq(courseFormRequirements.shopId, shopId),
        inArray(courseFormRequirements.courseId, [...courseIds]),
        isNull(courseFormRequirements.deletedAt),
        eq(courseForms.shopId, shopId),
        isNull(courseForms.deletedAt),
        eq(courseFormVersions.shopId, shopId),
      ),
    )
    .orderBy(
      asc(courseFormRequirements.position),
      asc(courseForms.id),
      desc(courseFormVersions.version),
    );
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.courseId}:${row.formId}`;
    // The first row per (course, form) is the current version.
    if (seen.has(key)) continue;
    seen.add(key);
    if (!courseFormAwaitingText(row.body)) continue;
    const list = result.get(row.courseId) ?? [];
    list.push({ formId: row.formId, title: row.title });
    result.set(row.courseId, list);
  }
  return result;
}

/**
 * The forms each trip's course requires, by trip; forms awaiting text are absent. A session that has started keeps
 * its forms and version (`alsoAccepted`), so an edit never re-asks students in the water (ADR 20261008-course-forms).
 */
export async function requiredCourseFormsForTrips(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
  now: Date = nowDate(),
): Promise<Map<string, RequiredCourseForm[]>> {
  const result = new Map<string, RequiredCourseForm[]>();
  if (tripIds.length === 0) return result;
  const rows = await db
    .select({
      tripId: trips.id,
      startsAt: trips.startsAt,
      formId: courseForms.id,
      medicalScreening: courseForms.medicalScreening,
      position: courseFormRequirements.position,
      maxAgeYears: courseFormRequirements.maxAgeYears,
      timezone: shops.timezone,
      requiredSince: courseFormRequirements.createdAt,
      versionId: courseFormVersions.id,
      version: courseFormVersions.version,
      versionCreatedAt: courseFormVersions.createdAt,
      title: courseFormVersions.title,
      body: courseFormVersions.body,
    })
    .from(trips)
    .innerJoin(courseFormRequirements, eq(courseFormRequirements.courseId, trips.courseId))
    .innerJoin(courseForms, eq(courseForms.id, courseFormRequirements.formId))
    .innerJoin(courseFormVersions, eq(courseFormVersions.formId, courseForms.id))
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(
      and(
        eq(trips.shopId, shopId),
        inArray(trips.id, [...tripIds]),
        eq(courseFormRequirements.shopId, shopId),
        isNull(courseFormRequirements.deletedAt),
        eq(courseForms.shopId, shopId),
        isNull(courseForms.deletedAt),
        eq(courseFormVersions.shopId, shopId),
      ),
    )
    .orderBy(asc(courseFormRequirements.position), desc(courseFormVersions.version));
  // Every version of each (trip, form), newest first.
  type VersionRow = (typeof rows)[number];
  const versionsByKey = new Map<string, [VersionRow, ...VersionRow[]]>();
  for (const row of rows) {
    const key = `${row.tripId}:${row.formId}`;
    const versions = versionsByKey.get(key);
    if (versions) versions.push(row);
    else versionsByKey.set(key, [row]);
  }
  for (const versions of versionsByKey.values()) {
    const [current] = versions;
    const started = current.startsAt <= now;
    let asked = courseFormAwaitingText(current.body) ? null : current;
    const alsoAccepted: string[] = [];
    if (started) {
      // Added after the session began: the session never agreed to ask it.
      if (current.requiredSince > current.startsAt) continue;
      const atStart = versions.find((row) => row.versionCreatedAt <= current.startsAt);
      // No words yet when the session began: nothing was asked then either.
      if (!atStart || courseFormAwaitingText(atStart.body)) continue;
      if (!asked) asked = atStart;
      if (atStart.versionId !== asked.versionId) alsoAccepted.push(atStart.versionId);
    }
    if (!asked) continue;
    const list = result.get(current.tripId) ?? [];
    list.push({
      shopId,
      formId: asked.formId,
      versionId: asked.versionId,
      version: asked.version,
      title: asked.title,
      position: current.position,
      ...(current.medicalScreening ? { medicalScreening: true } : {}),
      // Measured on the session's first day in the shop's zone.
      // A medical statement is everyone's, whatever a row says (G3).
      ...(current.maxAgeYears !== null && !current.medicalScreening
        ? {
            maxAgeYears: current.maxAgeYears,
            sessionFirstDay: calendarDateInTimezone(current.startsAt, current.timezone),
          }
        : {}),
      ...(alsoAccepted.length > 0 ? { alsoAccepted } : {}),
    });
    result.set(current.tripId, list);
  }
  for (const list of result.values()) list.sort((a, b) => a.position - b.position);
  return result;
}
