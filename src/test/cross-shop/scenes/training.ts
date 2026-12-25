import { and, eq } from "drizzle-orm";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import {
  bookings,
  courseElearningCodes,
  courseFormRequirements,
  courseForms,
  courseFormVersions,
  tripAssignments,
  tripDives,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import { cancelUnusedCourseCodes, recordCourseCodes } from "@/db/training/course-codes";
import { refileCourseFormRecords } from "@/db/training/course-forms";
import { BODY, signCourseForm } from "@/db/training/course-forms.test-support";
import {
  courseFormSignaturesForBookings,
  getCourseFormsForBooking,
  guardianOwedFor,
} from "@/db/training/course-forms-enrollment";
import {
  attachStandardCourseForms,
  courseFormListRefusal,
  courseFormsAwaitingTextByCourse,
  listCourseFormAgeBounds,
  listCourseFormRequirements,
  requiredCourseFormsForTrips,
  setCourseFormRequirements,
} from "@/db/training/course-forms-requirements";
import { courseFormDisplayDigest, signCourseFormForLink } from "@/db/training/course-forms-sign";
import {
  markableTrainingDives,
  resolveTrainingMarks,
  teachesSessionAsRostered,
  trainingDiveRoom,
} from "@/db/training/training-mark-resolve";
import { markTrainingDive, trainingMarksForRoster } from "@/db/training/training-marks";
import { invalidateTrainingPlansForCrewChange } from "@/db/training/training-plan-crew";
import { forgetTrainingPlanPeople } from "@/db/training/training-plan-privacy";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { fillCourseFormText } from "@/lib/training/course-forms";
import { insertBooking, insertCourse, insertPerson, insertStaff, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { fromNow } from "./trips-rows";

const STUDENT = "Swept Student";

async function insertSession(db: AppDb, a: ShopA) {
  const course = await insertCourse(db, {
    shopId: a.shopId,
    agency: "PADI",
    certifiesLevel: "open_water",
  });
  const session = await insertTrip(db, a.shopId, {
    courseId: course.id,
    startsAt: fromNow(24),
    endsAt: fromNow(96),
  });
  const instructor = await insertStaff(db, a.shopId, ["instructor"], {
    fullName: "Swept Instructor",
  });
  await db.insert(tripAssignments).values({
    shopId: a.shopId,
    tripId: session.id,
    personId: instructor.id,
    assignedByPersonId: a.staffId,
  });
  return { course, session, instructor };
}

async function insertStudent(db: AppDb, a: ShopA, sessionId: string) {
  const person = await insertPerson(db, a.shopId, { fullName: STUDENT });
  const enrollment = await insertBooking(db, {
    shopId: a.shopId,
    tripId: sessionId,
    personId: person.id,
  });
  return { person, enrollment };
}

async function insertForm(db: AppDb, a: ShopA, courseId: string, body: string, position: number) {
  const [form] = await db.insert(courseForms).values({ shopId: a.shopId }).returning();
  if (!form) throw new Error("no course form");
  const [version] = await db
    .insert(courseFormVersions)
    .values({ shopId: a.shopId, formId: form.id, version: 1, title: "Swept release", body })
    .returning();
  if (!version) throw new Error("no course form version");
  await db
    .insert(courseFormRequirements)
    .values({ shopId: a.shopId, courseId, formId: form.id, position, maxAgeYears: 90 });
  return { form, version };
}

const SEVENTEEN_WHEN_SIGNED = shiftCalendarDate(
  calendarDateInTimezone(nowDate(), "UTC"),
  -17 * 365,
);
const ONCE_GROWN = shiftCalendarDate(calendarDateInTimezone(nowDate(), "UTC"), 4 * 365);

const formScene = scene(
  async (db, a) => {
    const { course, session } = await insertSession(db, a);
    const signed = await insertStudent(db, a, session.id);
    const unsigned = await insertStudent(db, a, session.id);
    const written = await insertForm(db, a, course.id, BODY, 0);
    const blank = await insertForm(db, a, course.id, "", 1);
    const outcome = await signCourseForm(db, {
      shopId: a.shopId,
      bookingId: signed.enrollment.id,
      formVersionId: written.version.id,
      signerName: STUDENT,
      agreed: true,
    });
    if (!outcome.ok) throw new Error(`course form not signed: ${outcome.reason}`);
    const issued = await issueBookingCapability(db, {
      shopId: a.shopId,
      bookingId: unsigned.enrollment.id,
      purpose: "course_forms",
    });
    const forms = await getCourseFormsForBooking(db, a.shopId, unsigned.enrollment.id);
    const [version] = await db
      .select({ body: courseFormVersions.body })
      .from(courseFormVersions)
      .where(
        and(eq(courseFormVersions.id, written.version.id), eq(courseFormVersions.shopId, a.shopId)),
      );
    if (!issued || !forms || !version) throw new Error("no course forms link");
    const digest = courseFormDisplayDigest({
      shopId: a.shopId,
      bookingId: unsigned.enrollment.id,
      formVersionId: written.version.id,
      body: fillCourseFormText(version.body, forms.enrollment.context),
      context: forms.enrollment.context,
    });
    const signedForms = await getCourseFormsForBooking(db, a.shopId, signed.enrollment.id);
    const required = (await requiredCourseFormsForTrips(db, a.shopId, [session.id]))
      .get(session.id)
      ?.find((form) => form.versionId === written.version.id);
    if (!signedForms || !required) throw new Error("no signed course form");
    const other = await insertPerson(db, a.shopId);
    await db.insert(courseElearningCodes).values({
      shopId: a.shopId,
      courseId: course.id,
      code: "SWEPT-UNUSED",
    });
    return {
      course,
      session,
      signed,
      unsigned,
      written,
      blank,
      token: issued.token,
      digest,
      other,
      signedForms,
      required,
    };
  },
  ({ shopId }, made) => {
    const { course, session, signed, unsigned, written, blank, signedForms, required } = made;
    const formIds = [written.form.id, blank.form.id];
    return [
      call(recordCourseCodes, { shopId, courseId: course.id, text: "SWEPT-CODE-1" }),
      call(cancelUnusedCourseCodes, { shopId, courseId: course.id }),
      call(listCourseFormRequirements, shopId, course.id),
      call(listCourseFormAgeBounds, shopId, course.id),
      call(courseFormsAwaitingTextByCourse, shopId, [course.id]),
      call(requiredCourseFormsForTrips, shopId, [session.id]),
      call(courseFormSignaturesForBookings, shopId, [signed.enrollment.id]),
      call(
        guardianOwedFor,
        shopId,
        { ...signedForms.enrollment, dateOfBirth: SEVENTEEN_WHEN_SIGNED },
        required,
        ONCE_GROWN,
      ),
      call(courseFormListRefusal, shopId, formIds, new Map([[written.form.id, 80]])),
      call(setCourseFormRequirements, {
        shopId,
        courseId: course.id,
        formIds,
        mayNarrow: true,
      }),
      call(attachStandardCourseForms, {
        shopId,
        courseId: course.id,
        titles: ["Swept standard form"],
      }),
      call(signCourseFormForLink, {
        shopId,
        bookingId: unsigned.enrollment.id,
        formVersionId: written.version.id,
        signerName: STUDENT,
        agreed: true,
        token: made.token,
        displayedDigest: made.digest,
      }),
      call(refileCourseFormRecords, {
        shopId,
        fromPersonId: signed.person.id,
        toPersonId: made.other.id,
      }),
      call(listCourseSeatsInTraining, shopId, [signed.person.id]),
    ];
  },
);

const markScene = scene(
  async (db, a) => {
    const { course, session, instructor } = await insertSession(db, a);
    const departure = await insertTrip(db, a.shopId, { startsAt: fromNow(48), plannedDives: 1 });
    await db
      .insert(tripDives)
      .values({ tripId: departure.id, diveNumber: 1, diveSiteId: a.siteId });
    await db.insert(tripAssignments).values({
      shopId: a.shopId,
      tripId: departure.id,
      personId: instructor.id,
      assignedByPersonId: a.staffId,
    });
    const marked = await insertStudent(db, a, session.id);
    const markedSeat = await insertBooking(db, {
      shopId: a.shopId,
      tripId: departure.id,
      personId: marked.person.id,
      trainingEnrollmentBookingId: marked.enrollment.id,
      trainingMarkedAt: a.now,
      trainingMarkedByPersonId: a.staffId,
    });
    const unmarked = await insertStudent(db, a, session.id);
    const unmarkedSeat = await insertBooking(db, {
      shopId: a.shopId,
      tripId: departure.id,
      personId: unmarked.person.id,
    });
    return { course, session, instructor, departure, marked, markedSeat, unmarked, unmarkedSeat };
  },
  ({ shopId, staffId }, made, a) => {
    const { session, instructor, departure, marked, markedSeat, unmarked, unmarkedSeat } = made;
    const enrolled = {
      minimumLevel: null,
      certifiesLevel: "open_water" as const,
      sourceTemplateSlug: null,
      intro: false,
      agency: "PADI",
    };
    const rosterSeat = {
      participantType: "diver" as const,
      status: "booked",
      identityHeld: false,
      trainingClearedAt: null,
      trainingClearedByPersonId: null,
      trainingClearedReason: null,
    };
    return [
      call(teachesSessionAsRostered, { shopId, tripId: session.id, personId: instructor.id }),
      call(trainingDiveRoom, shopId, [
        { departureTripId: departure.id, sessionTripId: session.id, course: enrolled },
      ]),
      call(resolveTrainingMarks, shopId, [
        {
          bookingId: markedSeat.id,
          tripId: departure.id,
          enrollmentBookingId: marked.enrollment.id,
          seat: {
            personId: marked.person.id,
            participantType: "diver",
            onCourseSession: false,
            departureStartsAt: departure.startsAt,
          },
        },
      ]),
      call(markableTrainingDives, shopId, unmarked.person.id, departure),
      call(markTrainingDive, {
        shopId,
        bookingId: unmarkedSeat.id,
        enrollmentBookingId: unmarked.enrollment.id,
        actorPersonId: staffId,
      }),
      call(trainingMarksForRoster, shopId, departure, [
        {
          ...rosterSeat,
          bookingId: markedSeat.id,
          personId: marked.person.id,
          trainingEnrollmentBookingId: marked.enrollment.id,
          trainingMarkedAt: a.now,
          trainingMarkedByPersonId: a.staffId,
        },
        {
          ...rosterSeat,
          bookingId: unmarkedSeat.id,
          personId: unmarked.person.id,
          trainingEnrollmentBookingId: null,
          trainingMarkedAt: null,
          trainingMarkedByPersonId: null,
        },
      ]),
    ];
  },
);

const planScene = scene(
  async (db, a) => {
    const { session, instructor } = await insertSession(db, a);
    const student = await insertStudent(db, a, session.id);
    const plan = {
      trainingPlanInstructorPersonId: instructor.id,
      trainingPlanByPersonId: a.staffId,
      trainingPlanAt: a.now,
    };
    await db.update(bookings).set(plan).where(eq(bookings.id, student.enrollment.id));
    await db.update(tripAssignments).set(plan).where(eq(tripAssignments.tripId, session.id));
    return { session, instructor };
  },
  ({ shopId }, { session, instructor }) => [
    call(invalidateTrainingPlansForCrewChange, shopId, session.id, [instructor.id]),
    call(forgetTrainingPlanPeople, shopId, [instructor.id]),
  ],
);

export const TRAINING_SCENES: readonly Scene[] = [formScene, markScene, planScene];
