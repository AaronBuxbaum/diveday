import { and, asc, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordActivityRow } from "@/db/platform/operations";
import {
  bookings,
  courseFormRecords,
  courseFormRequirements,
  courseForms,
  courseFormVersions,
  includingRemoved,
  peopleWithRemoved,
  trips,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import {
  COURSE_FORM_INTEGRITY_VERSION_ERASED,
  COURSE_FORM_INTEGRITY_VERSION_SIGNED,
  courseFormSeal,
  verifyCourseFormIntegrity,
} from "@/lib/training/course-form-integrity";
import { courseFormTextChanged, normalizeCourseFormText } from "@/lib/training/course-forms";

/**
 * Course forms, the stateful half (ADR 20261008-course-forms); the owing rule is `src/lib/training/course-forms.ts`.
 * Every id from a form is re-proven against the caller's shop before it is written.
 */

/** A live form with its current words, for the editor and the course's picker. */
export type CourseFormSummary = {
  id: string;
  title: string;
  body: string;
  version: number;
  versionId: string;
  updatedAt: Date;
  /** A medical statement: keeps blocking boarding whatever the switch says. */
  medicalScreening: boolean;
};

/** Live forms with current versions, oldest first, then title, then id (the seed stamps one time). */
export async function listCourseForms(
  db: DbExecutor,
  shopId: string,
): Promise<CourseFormSummary[]> {
  const rows = await db
    .select({
      id: courseForms.id,
      medicalScreening: courseForms.medicalScreening,
      createdAt: courseForms.createdAt,
      versionId: courseFormVersions.id,
      version: courseFormVersions.version,
      title: courseFormVersions.title,
      body: courseFormVersions.body,
      versionCreatedAt: courseFormVersions.createdAt,
    })
    .from(courseForms)
    .innerJoin(courseFormVersions, eq(courseFormVersions.formId, courseForms.id))
    .where(
      and(
        eq(courseForms.shopId, shopId),
        eq(courseFormVersions.shopId, shopId),
        isNull(courseForms.deletedAt),
      ),
    )
    .orderBy(asc(courseForms.id), desc(courseFormVersions.version));
  const current = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (!current.has(row.id)) current.set(row.id, row);
  }
  return [...current.values()]
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        byCodePoint(a.title, b.title) ||
        byCodePoint(a.id, b.id),
    )
    .map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      version: row.version,
      versionId: row.versionId,
      updatedAt: row.versionCreatedAt,
      medicalScreening: row.medicalScreening,
    }));
}

/** A comparison no runtime locale can change. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A new form, at version 1. */
export async function createCourseForm(
  db: AppDb,
  input: {
    shopId: string;
    title: string;
    body: string;
    actorPersonId: string;
    medicalScreening?: boolean;
  },
): Promise<{ id: string }> {
  return db.transaction(async (tx) => {
    const form = firstRow(
      await tx
        .insert(courseForms)
        .values({ shopId: input.shopId, medicalScreening: input.medicalScreening ?? false })
        .returning({ id: courseForms.id }),
      "the course form just added",
    );
    await tx.insert(courseFormVersions).values({
      shopId: input.shopId,
      formId: form.id,
      version: 1,
      title: normalizeCourseFormText(input.title),
      body: normalizeCourseFormText(input.body),
      createdByPersonId: input.actorPersonId,
    });
    return { id: form.id };
  });
}

export type SaveCourseFormOutcome =
  | { ok: true; versioned: boolean; marked: boolean }
  | { ok: false; reason: "not_found" };

/** New words make a new version, never an update; identical words write nothing (a version re-asks every student). */
export async function recordCourseFormVersion(
  db: AppDb,
  input: {
    shopId: string;
    formId: string;
    title: string;
    body: string;
    actorPersonId: string;
    /** Absent leaves the marker as it is. */
    medicalScreening?: boolean;
  },
): Promise<SaveCourseFormOutcome> {
  return db.transaction(async (tx) => {
    const [form] = await tx
      .select({ id: courseForms.id, medicalScreening: courseForms.medicalScreening })
      .from(courseForms)
      .where(
        and(
          eq(courseForms.id, input.formId),
          eq(courseForms.shopId, input.shopId),
          isNull(courseForms.deletedAt),
        ),
      )
      // Two editors saving at once must not both claim the next number.
      .for("update");
    if (!form) return { ok: false, reason: "not_found" } as const;
    const current = firstRow(
      await tx
        .select()
        .from(courseFormVersions)
        .where(
          and(eq(courseFormVersions.formId, form.id), eq(courseFormVersions.shopId, input.shopId)),
        )
        .orderBy(desc(courseFormVersions.version)),
      "the course form's current version",
    );
    const next = {
      title: normalizeCourseFormText(input.title),
      body: normalizeCourseFormText(input.body),
    };
    // The marker is the form's identity, not its words: flipping it asks no
    // student to sign again, so it never writes a version.
    const marked =
      input.medicalScreening !== undefined && input.medicalScreening !== form.medicalScreening;
    if (marked) {
      await tx
        .update(courseForms)
        .set({ medicalScreening: input.medicalScreening })
        .where(and(eq(courseForms.id, form.id), eq(courseForms.shopId, input.shopId)));
      // Not a version, so this line is the mark's whole history: who flipped a
      // gate the boarding rail reads, and which way.
      const actor = firstRow(
        await tx
          .select({ name: peopleWithRemoved.fullName })
          .from(includingRemoved(peopleWithRemoved))
          .where(
            and(
              eq(peopleWithRemoved.id, input.actorPersonId),
              eq(peopleWithRemoved.shopId, input.shopId),
            ),
          ),
        "the staffer who changed the form",
      );
      await recordActivityRow(tx, {
        shopId: input.shopId,
        actorPersonId: input.actorPersonId,
        code: "course_form_medical_changed",
        params: {
          actor: actor.name,
          form: next.title,
          marked: input.medicalScreening ? "yes" : "no",
        },
        occurredAt: nowDate(),
      });
    }
    if (!courseFormTextChanged(current, next)) {
      return { ok: true, versioned: false, marked } as const;
    }
    await tx.insert(courseFormVersions).values({
      shopId: input.shopId,
      formId: form.id,
      version: current.version + 1,
      title: next.title,
      body: next.body,
      createdByPersonId: input.actorPersonId,
    });
    return { ok: true, versioned: true, marked } as const;
  });
}

/** Soft delete (ADR 20260820-every-delete-is-soft); courses stop asking for it, signed records stay. */
export async function deleteCourseForm(
  db: AppDb,
  input: { shopId: string; formId: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .update(courseForms)
      .set({ deletedAt: now })
      .where(
        and(
          eq(courseForms.id, input.formId),
          eq(courseForms.shopId, input.shopId),
          isNull(courseForms.deletedAt),
        ),
      )
      .returning({ id: courseForms.id });
    if (!deleted) return false;
    await tx
      .update(courseFormRequirements)
      .set({ deletedAt: now })
      .where(
        and(
          eq(courseFormRequirements.formId, deleted.id),
          eq(courseFormRequirements.shopId, input.shopId),
          isNull(courseFormRequirements.deletedAt),
        ),
      );
    return true;
  });
}

/** How many students, on how many sessions, a change to forms reaches. */
export type CourseFormImpact = { students: number; sessions: number };

/** Who a new version re-asks, by form id: current signers on sessions not yet started. */
export async function courseFormResignImpact(
  db: DbExecutor,
  shopId: string,
  now: Date = nowDate(),
): Promise<Map<string, CourseFormImpact>> {
  const result = new Map<string, CourseFormImpact>();
  const current = await listCourseForms(db, shopId);
  if (current.length === 0) return result;
  const rows = await db
    .selectDistinct({
      formId: courseFormRecords.formId,
      bookingId: bookings.id,
      tripId: trips.id,
    })
    .from(courseFormRecords)
    .innerJoin(bookings, eq(bookings.id, courseFormRecords.bookingId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(
      courseFormRequirements,
      and(
        eq(courseFormRequirements.courseId, trips.courseId),
        eq(courseFormRequirements.formId, courseFormRecords.formId),
      ),
    )
    .where(
      and(
        eq(courseFormRecords.shopId, shopId),
        inArray(
          courseFormRecords.formVersionId,
          current.map((form) => form.versionId),
        ),
        eq(bookings.shopId, shopId),
        seatNotCancelled,
        eq(trips.shopId, shopId),
        ne(trips.status, "cancelled"),
        gt(trips.startsAt, now),
        eq(courseFormRequirements.shopId, shopId),
        isNull(courseFormRequirements.deletedAt),
      ),
    );
  const seen = new Map<string, { bookings: Set<string>; trips: Set<string> }>();
  for (const row of rows) {
    const entry = seen.get(row.formId) ?? { bookings: new Set(), trips: new Set() };
    entry.bookings.add(row.bookingId);
    entry.trips.add(row.tripId);
    seen.set(row.formId, entry);
  }
  for (const [formId, entry] of seen) {
    result.set(formId, { students: entry.bookings.size, sessions: entry.trips.size });
  }
  return result;
}

/** Who a form added to the course asks: live seats on sessions not yet started. */
export async function courseUpcomingEnrollment(
  db: DbExecutor,
  shopId: string,
  courseId: string,
  now: Date = nowDate(),
): Promise<CourseFormImpact> {
  const rows = await db
    .select({ bookingId: bookings.id, tripId: trips.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        seatNotCancelled,
        eq(bookings.participantType, "diver"),
        eq(trips.shopId, shopId),
        eq(trips.courseId, courseId),
        ne(trips.status, "cancelled"),
        gt(trips.startsAt, now),
      ),
    );
  return {
    students: new Set(rows.map((row) => row.bookingId)).size,
    sessions: new Set(rows.map((row) => row.tripId)).size,
  };
}

/**
 * Refile signed course forms under the merge's survivor. `person_id` is sealed, so each verified record is re-sealed
 * under a row lock; unsealed or failing ones move as they are, so a merge never launders an edit.
 */
export async function refileCourseFormRecords(
  tx: DbExecutor,
  input: { shopId: string; fromPersonId: string; toPersonId: string },
): Promise<void> {
  const records = await tx
    .select()
    .from(courseFormRecords)
    .where(
      and(
        eq(courseFormRecords.shopId, input.shopId),
        eq(courseFormRecords.personId, input.fromPersonId),
      ),
    )
    .for("update");
  for (const record of records) {
    const version = record.integrityVersion;
    const reseal =
      verifyCourseFormIntegrity(record) === "valid" &&
      (version === COURSE_FORM_INTEGRITY_VERSION_SIGNED ||
        version === COURSE_FORM_INTEGRITY_VERSION_ERASED)
        ? courseFormSeal({ ...record, personId: input.toPersonId }, version)
        : {};
    await tx
      .update(courseFormRecords)
      .set({ personId: input.toPersonId, ...reseal })
      .where(and(eq(courseFormRecords.id, record.id), eq(courseFormRecords.shopId, input.shopId)));
  }
}
