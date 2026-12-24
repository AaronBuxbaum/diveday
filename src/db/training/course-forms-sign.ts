import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEventsForPerson } from "@/db/boarding/manifest-events";
import { lockBookingCapabilityForToken } from "@/db/bookings/booking-capability-lifecycle";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import {
  bookingCapabilities,
  bookings,
  courseFormRecords,
  courseForms,
  courseFormVersions,
  courses,
  includingDeleted,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { authSecret } from "@/lib/accounts/auth-secret";
import { can, isStaff } from "@/lib/accounts/authz";
import {
  type GuardianRelationship,
  isGuardianRelationship,
  signingDate,
} from "@/lib/people/guardian";
import { personNamesMatch } from "@/lib/people/person-name";
import { deriveLabelKey } from "@/lib/platform/signed-token";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  COURSE_FORM_INTEGRITY_VERSION_SIGNED,
  courseFormSeal,
  verifyCourseFormIntegrity,
} from "@/lib/training/course-form-integrity";
import {
  type CourseFormContext,
  fillCourseFormText,
  type RequiredCourseForm,
} from "@/lib/training/course-forms";
import { hasReturned } from "@/lib/trips/trips";
import {
  inPersonAttestationProvider,
  localTypedConsentProvider,
  namesakeAttestationProvider,
} from "@/lib/waivers/signatures";
import {
  type Enrollment,
  enrollmentFor,
  guardianOwedFor,
  verifyCourseFormsLink,
} from "./course-forms-enrollment";
import { requiredCourseFormsForTrips } from "./course-forms-requirements";
import { PAPER_COPY_UNCONFIRMED, type PaperCourseFormInput } from "./paper-course-form-input";
import { teachesSessionAsRostered } from "./training-mark-resolve";

/** The guardian's half of a minor's form, as the page collects it. */
export type CourseFormGuardianInput = {
  name: string;
  relationship: string;
  agreed: boolean;
};

export type SignCourseFormOutcome =
  | { ok: true; recordId: string; alreadySigned: boolean }
  | {
      ok: false;
      reason: /** Not a live seat of this shop, a held seat, or a course that has finished. */
        | "unavailable"
        /** The version the page showed is no longer the one the course asks for. */
        | "version_changed"
        | "invalid_signature"
        | "name_mismatch"
        | "guardian_required"
        | "guardian_invalid";
    };

/** The current required version this id names for this enrollment, or null. */
function requiredVersion(
  required: readonly RequiredCourseForm[],
  formVersionId: string,
): RequiredCourseForm | null {
  return required.find((form) => form.versionId === formVersionId) ?? null;
}

/**
 * A student signs one form on a proven link. The name must be the student's (`completeWaiver`'s rules, guardian
 * included); a stale version is refused. Idempotent per enrollment and version, but for a late guardian's half.
 */
type SignCourseFormInput = {
  shopId: string;
  bookingId: string;
  formVersionId: string;
  signerName: string;
  agreed: boolean;
  guardian?: CourseFormGuardianInput;
  now?: Date;
};

/** Recheck the exact bearer and its seat under locks before recording consent. */
export async function signCourseFormForLink(
  db: AppDb,
  input: SignCourseFormInput & { token: string; displayedDigest: string },
): Promise<SignCourseFormOutcome> {
  return signCourseFormInTransaction(db, input, input.token, input.displayedDigest);
}

/** Authenticate the exact words and placeholder values displayed to this seat. */
export function courseFormDisplayDigest(input: {
  shopId: string;
  bookingId: string;
  formVersionId: string;
  body: string;
  context: CourseFormContext;
}): string {
  if (!authSecret) throw new Error("AUTH_SECRET is required to authenticate course forms.");
  const key = deriveLabelKey(authSecret, "diveday course form display v1");
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        input.shopId,
        input.bookingId,
        input.formVersionId,
        input.body,
        input.context.shopName,
        input.context.courseTitle,
        input.context.instructorNames,
      ]),
    )
    .digest("hex");
}

async function signCourseFormInTransaction(
  db: AppDb,
  input: SignCourseFormInput,
  token: string,
  displayedDigest: string,
): Promise<SignCourseFormOutcome> {
  let signer: string | null = null;
  const outcome = await db.transaction(async (tx): Promise<SignCourseFormOutcome> => {
    if (!(await lockFormsLinkRows(tx, input.shopId, input.bookingId, token))) {
      return { ok: false, reason: "unavailable" };
    }
    const enrollment = await enrollmentFor(tx, input.shopId, input.bookingId);
    if (!enrollment || enrollment.identityHeld) {
      return { ok: false, reason: "unavailable" };
    }
    // mutation-ok: a lock for concurrent edits; any version it refuses, requiredVersion below refuses with the same reason
    if (!(await lockCourseFormInputs(tx, input.shopId, enrollment.tripId, input.formVersionId))) {
      return { ok: false, reason: "version_changed" };
    }
    // A form lock can block past the bearer expiry or the end of the trip.
    // Re-read time and capability only after every potentially blocking lock.
    const now = input.now ?? nowDate();
    const link = await verifyCourseFormsLink(tx, token, now);
    if (link?.shopId !== input.shopId || link.bookingId !== input.bookingId) {
      return { ok: false, reason: "unavailable" };
    }
    if (hasReturned(enrollment.endsAt, now)) return { ok: false, reason: "unavailable" };
    const evidence = localTypedConsentProvider.capture({
      signerName: input.signerName,
      agreed: input.agreed,
      signedAt: now,
    });
    if (!evidence) return { ok: false, reason: "invalid_signature" };
    signer = enrollment.personId;
    const required =
      (await requiredCourseFormsForTrips(tx, input.shopId, [enrollment.tripId], now)).get(
        enrollment.tripId,
      ) ?? [];
    const form = requiredVersion(required, input.formVersionId);
    if (!form) return { ok: false, reason: "version_changed" };
    const [version] = await tx
      .select({ body: courseFormVersions.body })
      .from(courseFormVersions)
      .where(
        and(eq(courseFormVersions.id, form.versionId), eq(courseFormVersions.shopId, input.shopId)),
      )
      .limit(1);
    if (!version || !/^[0-9a-f]{64}$/.test(displayedDigest)) {
      return { ok: false, reason: "version_changed" };
    }
    const expected = courseFormDisplayDigest({
      shopId: input.shopId,
      bookingId: input.bookingId,
      formVersionId: form.versionId,
      body: fillCourseFormText(version.body, enrollment.context),
      context: enrollment.context,
    });
    if (!timingSafeEqual(Buffer.from(displayedDigest, "hex"), Buffer.from(expected, "hex"))) {
      return { ok: false, reason: "version_changed" };
    }
    if (!personNamesMatch(evidence.signerName, enrollment.fullName)) {
      return { ok: false, reason: "name_mismatch" };
    }
    let guardian: GuardianEvidence | null = null;
    if (
      await guardianOwedFor(
        tx,
        input.shopId,
        enrollment,
        form,
        signingDate(now, enrollment.timezone),
      )
    ) {
      if (!input.guardian) return { ok: false, reason: "guardian_required" };
      const co = localTypedConsentProvider.capture({
        signerName: input.guardian.name,
        agreed: input.guardian.agreed,
        signedAt: now,
      });
      // No namesake exception online (ADR 20260907-guardian-co-signature).
      if (
        !co ||
        !isGuardianRelationship(input.guardian.relationship) ||
        personNamesMatch(co.signerName, enrollment.fullName)
      ) {
        return { ok: false, reason: "guardian_invalid" };
      }
      guardian = {
        name: co.signerName,
        relationship: input.guardian.relationship,
        method: co.method,
        consentedAt: co.consentedAt,
        signedAt: co.signedAt,
      };
    }
    return insertRecord(tx, {
      shopId: input.shopId,
      enrollment,
      form,
      signedName: evidence.signerName,
      method: evidence.method,
      recordedByPersonId: null,
      consentedAt: evidence.consentedAt,
      signedAt: evidence.signedAt,
      paperSignedOn: null,
      guardian,
    });
  });
  await publishSigned(db, input.shopId, signer, outcome);
  return outcome;
}

/** Lock departures in `moveBooking`'s sorted order, then both seats, revalidated; capabilities held through commit. */
export async function lockCourseFormSeatRows(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
): Promise<{ enrollmentId: string | null; personId: string } | null> {
  await boundLockWaits(tx);
  // Keep course-form QR issuance on erasure's shared lock order before either
  // person or departure rows are held.
  await lockBoardingCertificationEvidence(tx, shopId, "boarding");
  const [snapshot] = await tx
    .select({
      tripId: bookings.tripId,
      enrollmentId: bookings.trainingEnrollmentBookingId,
      personId: bookings.personId,
    })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!snapshot) return null;
  let enrollmentTripId: string | null = null;
  let enrollmentPersonId: string | null = null;
  if (snapshot.enrollmentId && snapshot.enrollmentId !== bookingId) {
    const [enrollment] = await tx
      .select({ tripId: bookings.tripId, personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.id, snapshot.enrollmentId), eq(bookings.shopId, shopId)))
      .limit(1);
    if (!enrollment) return null;
    enrollmentTripId = enrollment.tripId;
    enrollmentPersonId = enrollment.personId;
  }
  const subjectIds = [
    ...new Set([snapshot.personId, ...(enrollmentPersonId ? [enrollmentPersonId] : [])]),
  ].sort();
  const subjectRows = await tx
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(peopleWithRemoved.id, subjectIds),
        isNull(peopleWithRemoved.deletedAt),
      ),
    )
    .orderBy(peopleWithRemoved.id)
    .for("no key update");
  if (subjectRows.length !== subjectIds.length) return null;
  const tripIds = [
    ...new Set([snapshot.tripId, ...(enrollmentTripId ? [enrollmentTripId] : [])]),
  ].sort();
  const tripRows = await tx
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(inArray(tripsWithDeleted.id, tripIds), eq(tripsWithDeleted.shopId, shopId)))
    .orderBy(tripsWithDeleted.id)
    .for("no key update");
  if (tripRows.length !== tripIds.length) return null; // mutation-ok: bookings_trip_shop_fk keeps both departures there
  const [seat] = await lockSeatRows(
    tx
      .select({
        tripId: bookings.tripId,
        enrollmentId: bookings.trainingEnrollmentBookingId,
        courseId: tripsWithDeleted.courseId,
        personId: bookings.personId,
      })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookings.id, bookingId),
          eq(bookings.shopId, shopId),
          eq(tripsWithDeleted.shopId, shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      ),
    { of: bookings },
  );
  if (
    !seat ||
    seat.tripId !== snapshot.tripId ||
    seat.enrollmentId !== snapshot.enrollmentId ||
    seat.personId !== snapshot.personId ||
    (!seat.courseId && !seat.enrollmentId)
  )
    return null;
  if (seat.enrollmentId && seat.enrollmentId !== bookingId) {
    const [enrollment] = await lockSeatRows(
      tx
        .select({ tripId: bookings.tripId, personId: bookings.personId })
        .from(bookings)
        .where(and(eq(bookings.id, seat.enrollmentId), eq(bookings.shopId, shopId))),
    );
    if (
      !enrollment ||
      enrollment.tripId !== enrollmentTripId ||
      enrollment.personId !== enrollmentPersonId
    )
      return null;
  }
  return { enrollmentId: seat.enrollmentId, personId: seat.personId };
}

async function lockFormsLinkRows(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
  token: string,
): Promise<boolean> {
  const seat = await lockCourseFormSeatRows(tx, shopId, bookingId);
  if (!seat) return false;
  if (seat.enrollmentId && seat.enrollmentId !== bookingId) {
    // Revoking an enrollment's earlier links invalidates a charter link made
    // before that take-back. Serialize against changes to those existing rows.
    await tx
      .select({ id: bookingCapabilities.id })
      .from(bookingCapabilities)
      .where(
        and(
          eq(bookingCapabilities.shopId, shopId),
          eq(bookingCapabilities.bookingId, seat.enrollmentId),
          inArray(bookingCapabilities.purpose, ["readiness", "course_forms"]),
        ),
      )
      .orderBy(bookingCapabilities.id)
      .for("share");
  }
  // Name and birth date decide whose consent this is and whether a guardian
  // must sign, so their live row cannot change before this signature commits.
  const [person] = await tx
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(
        eq(peopleWithRemoved.id, seat.personId),
        eq(peopleWithRemoved.shopId, shopId),
        isNull(peopleWithRemoved.deletedAt),
      ),
    )
    .limit(1)
    .for("share");
  if (!person) return false;
  // The link that opened the forms: either kind that opens them.
  return lockBookingCapabilityForToken(tx, {
    shopId,
    bookingId,
    token,
    purposes: ["readiness", "course_forms"],
  });
}

/** The course's requirement set and the submitted form's current version stay stable during signing. */
async function lockCourseFormInputs(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  formVersionId: string,
): Promise<boolean> {
  const [course] = await tx
    .select({ id: courses.id })
    .from(courses)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.courseId, courses.id))
    .where(
      and(
        eq(courses.shopId, shopId),
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("share", { of: courses });
  if (!course) return false;
  const [form] = await tx
    .select({ id: courseForms.id })
    .from(courseForms)
    .innerJoin(courseFormVersions, eq(courseFormVersions.formId, courseForms.id))
    .where(
      and(
        eq(courseForms.shopId, shopId),
        isNull(courseForms.deletedAt),
        eq(courseFormVersions.shopId, shopId),
        eq(courseFormVersions.id, formVersionId),
      ),
    )
    .limit(1)
    .for("share", { of: courseForms });
  return Boolean(form);
}

/** After commit: a new record clears a blocker on the course seat and any marked charter. */
async function publishSigned(
  db: AppDb,
  shopId: string,
  personId: string | null,
  outcome: { ok: boolean; alreadySigned?: boolean },
): Promise<void> {
  if (!personId || !outcome.ok || outcome.alreadySigned) return;
  await publishManifestEventsForPerson(db, shopId, personId);
}

type GuardianEvidence = {
  name: string;
  relationship: GuardianRelationship;
  method: string;
  consentedAt: Date;
  signedAt: Date;
};

async function insertRecord(
  tx: DbExecutor,
  input: {
    shopId: string;
    enrollment: Enrollment;
    form: RequiredCourseForm;
    signedName: string;
    method: string;
    recordedByPersonId: string | null;
    consentedAt: Date;
    signedAt: Date;
    paperSignedOn: CalendarDate | null;
    guardian: GuardianEvidence | null;
  },
): Promise<SignCourseFormOutcome> {
  const [version] = await tx
    .select()
    .from(courseFormVersions)
    .where(
      and(
        eq(courseFormVersions.id, input.form.versionId),
        eq(courseFormVersions.shopId, input.shopId),
      ),
    )
    .limit(1);
  if (!version) return { ok: false, reason: "version_changed" };
  const guardianColumns = input.guardian
    ? {
        guardianName: input.guardian.name,
        guardianRelationship: input.guardian.relationship,
        guardianSignatureMethod: input.guardian.method,
        guardianConsentedAt: input.guardian.consentedAt,
        guardianSignedAt: input.guardian.signedAt,
      }
    : {};
  const [record] = await tx
    .insert(courseFormRecords)
    .values({
      shopId: input.shopId,
      bookingId: input.enrollment.bookingId,
      personId: input.enrollment.personId,
      formId: version.formId,
      formVersionId: version.id,
      formTitle: version.title,
      formVersion: version.version,
      // The words exactly as the student read them, placeholders filled, and
      // what they were filled with beside them.
      formBody: fillCourseFormText(version.body, input.enrollment.context),
      courseTitle: input.enrollment.context.courseTitle,
      tripId: input.enrollment.tripId,
      signedViaBookingId: input.enrollment.viaBookingId,
      instructorNames: input.enrollment.context.instructorNames,
      paperSignedOn: input.paperSignedOn,
      signedName: input.signedName,
      signatureMethod: input.method,
      recordedByPersonId: input.recordedByPersonId,
      consentedAt: input.consentedAt,
      signedAt: input.signedAt,
      ...guardianColumns,
    })
    .onConflictDoNothing({
      target: [courseFormRecords.bookingId, courseFormRecords.formVersionId],
    })
    .returning();
  if (record) {
    // Sealed in the transaction that wrote the evidence, over
    // the row as stored, the way the release seals its own.
    await tx
      .update(courseFormRecords)
      .set(courseFormSeal(record, COURSE_FORM_INTEGRITY_VERSION_SIGNED))
      .where(eq(courseFormRecords.id, record.id));
    return { ok: true, recordId: record.id, alreadySigned: false };
  }
  const [standing] = await tx
    .select()
    .from(courseFormRecords)
    .where(
      and(
        eq(courseFormRecords.bookingId, input.enrollment.bookingId),
        eq(courseFormRecords.formVersionId, version.id),
        eq(courseFormRecords.shopId, input.shopId),
      ),
    )
    .limit(1)
    // Locked: the seal check below and the write after it must see one row,
    // never one an erasure or a merge rewrote in between.
    .for("update");
  if (!standing) throw new Error("course form record conflict without a standing row");
  // The guardian's half, once, into a record with none. The seal moves only if it verified just before,
  // so an earlier edit is never laundered.
  if (input.guardian && standing.guardianSignedAt === null) {
    const sealHeld = verifyCourseFormIntegrity(standing) === "valid";
    const [completed] = await tx
      .update(courseFormRecords)
      .set(guardianColumns)
      .where(and(eq(courseFormRecords.id, standing.id), isNull(courseFormRecords.guardianSignedAt)))
      .returning();
    if (completed && sealHeld) {
      await tx
        .update(courseFormRecords)
        .set(courseFormSeal(completed, COURSE_FORM_INTEGRITY_VERSION_SIGNED))
        .where(eq(courseFormRecords.id, completed.id));
    }
  }
  return { ok: true, recordId: standing.id, alreadySigned: true };
}

export type PaperCourseFormOutcome =
  | SignCourseFormOutcome
  | {
      ok: false;
      reason:
        | "staff_not_found"
        /** From a marked charter's row: neither a forms manager nor the session's instructor. */
        | "not_authorized"
        | "guardian_name_matches_diver"
        /** The staffer did not confirm they hold the signed paper copy. */
        | "paper_copy_unconfirmed"
        /** The date on the paper is not a real day, or is after today. */
        | "invalid_date"
        /** The session is over: a form recorded now could not have counted for it. */
        | "session_ended";
    };

/**
 * A staffer records a paper form (as `recordInPersonWaiver`): `in_person_attested`, the staffer named, the namesake
 * rule unless they watched two people sign. Age is measured on the written date; refused on a held seat or past session.
 */
export async function recordPaperCourseForm(
  db: AppDb,
  input: PaperCourseFormInput,
): Promise<PaperCourseFormOutcome> {
  const { student, outcome } = await writePaperCourseForm(db, input);
  await publishSigned(db, input.shopId, student, outcome);
  return outcome;
}

export async function writePaperCourseForm(
  db: DbExecutor,
  input: PaperCourseFormInput,
): Promise<{ student: string | null; outcome: PaperCourseFormOutcome }> {
  const now = input.now ?? nowDate();
  if (!input.paperCopyConfirmed) return PAPER_COPY_UNCONFIRMED;
  let student: string | null = null;
  const outcome = await db.transaction(async (tx): Promise<PaperCourseFormOutcome> => {
    const roles = await loadActiveStaffRoles(tx, input.shopId, input.recordedByPersonId);
    if (!roles || !isStaff(roles)) return { ok: false, reason: "staff_not_found" };
    const enrollment = await enrollmentFor(tx, input.shopId, input.bookingId);
    // A held seat is not yet known to be this student's: a paper copy
    // recorded against it could be somebody else's signature.
    if (!enrollment || enrollment.identityHeld) return { ok: false, reason: "unavailable" };
    // From a charter seat's row: the forms manager or the session's instructor only (security review U4).
    if (
      enrollment.viaBookingId !== null &&
      !can(roles, "manageWaiverTemplates") &&
      !(await teachesSessionAsRostered(tx, {
        shopId: input.shopId,
        tripId: enrollment.tripId,
        personId: input.recordedByPersonId,
      }))
    ) {
      return { ok: false, reason: "not_authorized" };
    }
    student = enrollment.personId;
    if (hasReturned(enrollment.endsAt, now)) return { ok: false, reason: "session_ended" };
    const today = signingDate(now, enrollment.timezone);
    let paperSignedOn: CalendarDate | null = null;
    if (input.signedOn !== undefined && input.signedOn !== "") {
      if (!isValidCalendarDate(input.signedOn) || input.signedOn > today) {
        return { ok: false, reason: "invalid_date" };
      }
      paperSignedOn = input.signedOn;
    }
    const required =
      (await requiredCourseFormsForTrips(tx, input.shopId, [enrollment.tripId], now)).get(
        enrollment.tripId,
      ) ?? [];
    const form = required.find((candidate) => candidate.formId === input.formId);
    if (!form) return { ok: false, reason: "version_changed" };
    const evidence = inPersonAttestationProvider.capture({
      signerName: enrollment.fullName,
      agreed: true,
      signedAt: now,
    });
    if (!evidence) return { ok: false, reason: "invalid_signature" };
    let guardian: GuardianEvidence | null = null;
    if (await guardianOwedFor(tx, input.shopId, enrollment, form, paperSignedOn ?? today)) {
      if (!input.guardian) return { ok: false, reason: "guardian_required" };
      let co = inPersonAttestationProvider.capture({
        signerName: input.guardian.name,
        agreed: true,
        signedAt: now,
      });
      if (!co || !isGuardianRelationship(input.guardian.relationship)) {
        return { ok: false, reason: "guardian_invalid" };
      }
      if (personNamesMatch(co.signerName, enrollment.fullName)) {
        if (input.guardian.namesakeAttested !== true) {
          return { ok: false, reason: "guardian_name_matches_diver" };
        }
        co = namesakeAttestationProvider.capture({
          signerName: input.guardian.name,
          agreed: true,
          signedAt: now,
        });
        if (!co) return { ok: false, reason: "guardian_invalid" };
      }
      guardian = {
        name: co.signerName,
        relationship: input.guardian.relationship,
        method: co.method,
        consentedAt: co.consentedAt,
        signedAt: co.signedAt,
      };
    }
    return insertRecord(tx, {
      shopId: input.shopId,
      enrollment,
      form,
      signedName: evidence.signerName,
      method: evidence.method,
      recordedByPersonId: input.recordedByPersonId,
      consentedAt: evidence.consentedAt,
      signedAt: evidence.signedAt,
      paperSignedOn,
      guardian,
    });
  });
  return { student, outcome };
}
