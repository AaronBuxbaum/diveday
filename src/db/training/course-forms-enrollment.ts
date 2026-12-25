import { and, asc, eq, gte, inArray, ne } from "drizzle-orm";
import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import type { DbExecutor } from "@/db/client";
import {
  bookingCapabilities,
  bookings,
  courseFormRecords,
  courseFormVersions,
  courses,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  shops,
  tripAssignments,
  trips,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { guardianSignatureRequired } from "@/lib/people/guardian";
import { mustExist } from "@/lib/platform/must-exist";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  type CourseFormContext,
  type CourseFormGap,
  type CourseFormSignature,
  courseFormGaps,
  fillCourseFormText,
  isYouthForm,
  type RequiredCourseForm,
} from "@/lib/training/course-forms";
import { requiredCourseFormsForTrips } from "./course-forms-requirements";
import { resolveTrainingMarks } from "./training-mark-resolve";

/** Every course-form signature on these bookings, at this shop. */
export async function courseFormSignaturesForBookings(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<CourseFormSignature[]> {
  if (bookingIds.length === 0) return [];
  return db
    .select({
      shopId: courseFormRecords.shopId,
      bookingId: courseFormRecords.bookingId,
      personId: courseFormRecords.personId,
      formVersionId: courseFormRecords.formVersionId,
      signedAt: courseFormRecords.signedAt,
      guardianSignedAt: courseFormRecords.guardianSignedAt,
      paperSignedOn: courseFormRecords.paperSignedOn,
    })
    .from(courseFormRecords)
    .where(
      and(
        eq(courseFormRecords.shopId, shopId),
        inArray(courseFormRecords.bookingId, [...bookingIds]),
      ),
    );
}

/** Who may open a forms page: a `course_forms` link (`formsOnly`) or the diver's `readiness` link; null otherwise. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function verifyCourseFormsLink(
  db: DbExecutor,
  token: string,
  now?: Date,
): Promise<{ shopId: string; bookingId: string; formsOnly: boolean } | null> {
  const formsOnly = await verifyBookingCapability(db, { token, purpose: "course_forms", now });
  if (formsOnly)
    return { shopId: formsOnly.shopId, bookingId: formsOnly.bookingId, formsOnly: true };
  const readiness = await verifyBookingCapability(db, { token, purpose: "readiness", now });
  if (readiness)
    return { shopId: readiness.shopId, bookingId: readiness.bookingId, formsOnly: false };
  return null;
}

/** One booking's enrollment, as the signing page and the writers need it. */
export type Enrollment = {
  bookingId: string;
  personId: string;
  fullName: string;
  dateOfBirth: string | null;
  /** The seat's booker said "Under 18" (`bookings.minor_declared_at`). */
  minorDeclared: boolean;
  identityHeld: boolean;
  /** The seat this was reached from when it is not the enrollment's own (a training mark). */
  viaBookingId: string | null;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** What a form's placeholders are filled with (`fillCourseFormText`). */
  context: CourseFormContext;
};

/** The session's instructors for `{instructorNames}`: rostered as instructor, else crew with the instructor role. */
async function sessionInstructorNames(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<string> {
  const rows = await db
    .select({
      name: peopleWithRemoved.fullName,
      tripRole: tripAssignments.tripRole,
      role: personRoles.role,
    })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .leftJoin(
      personRoles,
      and(eq(personRoles.personId, peopleWithRemoved.id), eq(personRoles.role, "instructor")),
    )
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(tripAssignments.tripId, tripId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName));
  const names = rows
    .filter((row) =>
      row.tripRole === null ? row.role === "instructor" : row.tripRole === "instructor",
    )
    .map((row) => row.name);
  return [...new Set(names)].join(", ");
}

/** One seat's row, as `enrollmentFor` reads it. Null when not a live diver seat of this shop. */
async function enrollmentRow(db: DbExecutor, shopId: string, bookingId: string) {
  const [row] = await db
    .select({
      bookingId: bookings.id,
      personId: peopleWithRemoved.id,
      fullName: peopleWithRemoved.fullName,
      dateOfBirth: peopleWithRemoved.dateOfBirth,
      minorDeclaredAt: bookings.minorDeclaredAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      participantType: bookings.participantType,
      trainingEnrollmentBookingId: bookings.trainingEnrollmentBookingId,
      trainingMarkedAt: bookings.trainingMarkedAt,
      tripId: trips.id,
      tripTitle: trips.title,
      courseId: trips.courseId,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      timezone: shops.timezone,
      shopName: shops.name,
      courseTitle: courses.title,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, shopId)))
    .where(
      and(
        eq(bookings.id, bookingId),
        eq(bookings.shopId, shopId),
        seatNotCancelled,
        // A snorkeler or a rider on a course session is not enrolled, and owes
        // none of its forms.
        eq(bookings.participantType, "diver"),
        eq(peopleWithRemoved.shopId, shopId),
        eq(trips.shopId, shopId),
        ne(trips.status, "cancelled"),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function toEnrollment(
  db: DbExecutor,
  shopId: string,
  row: NonNullable<Awaited<ReturnType<typeof enrollmentRow>>>,
): Promise<Enrollment> {
  return {
    bookingId: row.bookingId,
    personId: row.personId,
    fullName: row.fullName,
    dateOfBirth: row.dateOfBirth,
    minorDeclared: row.minorDeclaredAt !== null,
    identityHeld: row.identityUnconfirmedAt !== null,
    viaBookingId: null,
    tripId: row.tripId,
    tripTitle: row.tripTitle,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    timezone: row.timezone,
    context: {
      shopName: row.shopName,
      courseTitle: row.courseTitle ?? row.tripTitle,
      instructorNames: await sessionInstructorNames(db, shopId, row.tripId),
    },
  };
}

/** Whether a forms-opening link to this seat was revoked at or after `since`. */
async function linksTakenBackSince(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  since: Date,
): Promise<boolean> {
  const [row] = await db
    .select({ id: bookingCapabilities.id })
    .from(bookingCapabilities)
    .where(
      and(
        eq(bookingCapabilities.shopId, shopId),
        eq(bookingCapabilities.bookingId, bookingId),
        inArray(bookingCapabilities.purpose, ["readiness", "course_forms"]),
        gte(bookingCapabilities.revokedAt, since),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The enrollment a booking's forms belong to: its own course seat, or via a training mark (`resolveTrainingMarks`)
 * the marked course seat. A mark that no longer stands resolves to nothing; a hold on either seat holds signing.
 */
export async function enrollmentFor(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<Enrollment | null> {
  const row = await enrollmentRow(db, shopId, bookingId);
  if (!row) return null;
  if (row.courseId !== null || row.trainingEnrollmentBookingId === null) {
    return toEnrollment(db, shopId, row);
  }
  const state = (
    await resolveTrainingMarks(db, shopId, [
      {
        bookingId,
        tripId: row.tripId,
        enrollmentBookingId: row.trainingEnrollmentBookingId,
        seat: {
          personId: row.personId,
          participantType: row.participantType,
          onCourseSession: false,
          departureStartsAt: row.startsAt,
        },
      },
    ])
  ).get(bookingId);
  if (!state?.valid) return null;
  const target = await enrollmentRow(db, shopId, state.enrollmentBookingId);
  if (!target || target.courseId === null || target.personId !== row.personId) return null;
  // Links taken back from the course seat since the mark do not reopen through the charter (security review U2).
  const markedAt = mustExist(row.trainingMarkedAt, "when the seat was marked");
  if (await linksTakenBackSince(db, shopId, target.bookingId, markedAt)) return null;
  const enrollment = await toEnrollment(db, shopId, target);
  return {
    ...enrollment,
    identityHeld: enrollment.identityHeld || row.identityUnconfirmedAt !== null,
    viaBookingId: bookingId,
    // Either seat's "Under 18" asks the guardian: one flag for both (fail closed).
    minorDeclared: enrollment.minorDeclared || row.minorDeclaredAt !== null,
  };
}

/** A form as the student reads it; `guardian_missing` when only a parent's signature is owed. */
type CourseFormToSign = RequiredCourseForm & { body: string; gap: CourseFormGap };

export type CourseFormsForBooking = {
  enrollment: Enrollment;
  /** Every form the course requires, in order. */
  required: RequiredCourseForm[];
  /** The ones this enrollment still owes, in order, with their words. */
  outstanding: CourseFormToSign[];
};

/** What a student owes on one enrollment; null when not a live seat of this shop. */
export async function getCourseFormsForBooking(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date = nowDate(),
): Promise<CourseFormsForBooking | null> {
  const enrollment = await enrollmentFor(db, shopId, bookingId);
  if (!enrollment) return null;
  const required =
    (await requiredCourseFormsForTrips(db, shopId, [enrollment.tripId], now)).get(
      enrollment.tripId,
    ) ?? [];
  if (required.length === 0) return { enrollment, required, outstanding: [] };
  // The enrollment's, never the asked-for seat's: a charter seat carrying a
  // training mark reads the course seat's records.
  const signatures = await courseFormSignaturesForBookings(db, shopId, [enrollment.bookingId]);
  const owed = courseFormGaps({
    shopId,
    bookingId: enrollment.bookingId,
    personId: enrollment.personId,
    required,
    signatures,
    signer: {
      dateOfBirth: enrollment.dateOfBirth,
      minorDeclared: enrollment.minorDeclared,
      timezone: enrollment.timezone,
    },
  });
  if (owed.length === 0) return { enrollment, required, outstanding: [] };
  const bodies = await db
    .select({ id: courseFormVersions.id, body: courseFormVersions.body })
    .from(courseFormVersions)
    .where(
      and(
        eq(courseFormVersions.shopId, shopId),
        inArray(
          courseFormVersions.id,
          owed.map(({ form }) => form.versionId),
        ),
      ),
    );
  const bodyById = new Map(bodies.map((row) => [row.id, row.body]));
  return {
    enrollment,
    required,
    outstanding: owed.map(({ form, gap }) => ({
      ...form,
      gap,
      body: fillCourseFormText(
        mustExist(bodyById.get(form.versionId), "the words of an owed form"),
        enrollment.context,
      ),
    })),
  };
}

/** Whether a guardian is owed beside the student: a minor today, or signed as a minor without one. */
export async function guardianOwedFor(
  db: DbExecutor,
  shopId: string,
  enrollment: Enrollment,
  form: RequiredCourseForm,
  signedOn: CalendarDate,
): Promise<boolean> {
  // A youth form is co-signed whatever the record holds (H6).
  if (isYouthForm(form)) return true;
  if (guardianSignatureRequired(enrollment.dateOfBirth, signedOn, enrollment.minorDeclared)) {
    return true;
  }
  const signatures = await courseFormSignaturesForBookings(db, shopId, [enrollment.bookingId]);
  return courseFormGaps({
    shopId,
    bookingId: enrollment.bookingId,
    personId: enrollment.personId,
    required: [form],
    signatures,
    signer: {
      dateOfBirth: enrollment.dateOfBirth,
      minorDeclared: enrollment.minorDeclared,
      timezone: enrollment.timezone,
    },
  }).some(({ gap }) => gap === "guardian_missing");
}
