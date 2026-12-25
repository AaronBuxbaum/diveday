import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { queryAll } from "@/db/platform/query-helpers";
import {
  bookings,
  people,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import {
  readTrainingEnrollments,
  teachesSessionAsRostered,
  trustedCrewOfTrips,
} from "@/db/training/training-mark-resolve";
import { can } from "@/lib/accounts/authz";
import { groupCrewAssignments, inWaterCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { nowDate } from "@/lib/time/clock";
import { trainingMarkProblem } from "@/lib/training/training-mark";
import { hasReturned } from "@/lib/trips/trips";

type Subject = { kind: "assistant"; personId: string } | { kind: "student"; bookingId: string };

type PlanInput = {
  shopId: string;
  tripId: string;
  actorPersonId: string;
  subject: Subject;
  instructorPersonId: string | null;
};

async function clearPlan(tx: AppTransaction, input: PlanInput) {
  const cleared = {
    trainingPlanInstructorPersonId: null,
    trainingPlanByPersonId: null,
    trainingPlanAt: null,
  };
  if (input.subject.kind === "assistant") {
    await tx
      .update(tripAssignments)
      .set(cleared)
      .where(
        and(
          eq(tripAssignments.tripId, input.tripId),
          eq(tripAssignments.personId, input.subject.personId),
        ),
      );
  } else {
    await tx
      .update(bookings)
      .set(cleared)
      .where(
        and(
          eq(bookings.shopId, input.shopId),
          eq(bookings.tripId, input.tripId),
          eq(bookings.id, input.subject.bookingId),
        ),
      );
  }
}

type CrewMember = ReturnType<typeof groupCrewAssignments>[number];

type PlanContext = {
  crew: CrewMember[];
  departureCrew: NonNullable<ReturnType<Awaited<ReturnType<typeof trustedCrewOfTrips>>["get"]>>;
  trusted: (personId: string) => boolean;
  teacher: CrewMember;
  updatedAt: Date;
};

async function planForAssistant(
  tx: AppTransaction,
  input: PlanInput,
  assistantId: string,
  { crew, departureCrew, trusted, teacher, updatedAt }: PlanContext,
): Promise<{ ok: boolean }> {
  const assistant = crew.find((member) => member.personId === assistantId);
  if (
    !assistant ||
    !trusted(assistant.personId) ||
    !departureCrew.some(
      (member) =>
        member.personId === assistant.personId && inWaterCrewRole(member) === "certified_assistant",
    ) ||
    inWaterCrewRole(assistant) !== "certified_assistant" ||
    assistant.personId === teacher.personId
  )
    return { ok: false };
  await tx
    .update(tripAssignments)
    .set({
      trainingPlanInstructorPersonId: teacher.personId,
      trainingPlanByPersonId: input.actorPersonId,
      trainingPlanAt: updatedAt,
    })
    .where(
      and(
        eq(tripAssignments.tripId, input.tripId),
        eq(tripAssignments.personId, assistant.personId),
      ),
    );
  return { ok: true };
}

async function planForStudent(
  tx: AppTransaction,
  input: PlanInput,
  bookingId: string,
  trip: { courseId: string | null; startsAt: Date },
  { teacher, updatedAt }: PlanContext,
): Promise<{ ok: boolean }> {
  const [seat] = await lockSeatRows(
    tx
      .select({
        enrollmentId: bookings.trainingEnrollmentBookingId,
        status: bookings.status,
        personId: bookings.personId,
        participantType: bookings.participantType,
        identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      })
      .from(bookings)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .where(
        and(
          eq(bookings.id, bookingId),
          eq(bookings.tripId, input.tripId),
          eq(bookings.shopId, input.shopId),
          eq(peopleWithRemoved.shopId, input.shopId),
          isNull(peopleWithRemoved.deletedAt),
          isNull(peopleWithRemoved.anonymizedAt),
        ),
      ),
    { of: bookings },
  );
  if (!seat || seat.status === "cancelled" || seat.identityUnconfirmedAt || !seat.enrollmentId)
    return { ok: false };
  const enrollment =
    (await readTrainingEnrollments(tx, input.shopId, [seat.enrollmentId])).get(seat.enrollmentId) ??
    null;
  if (
    !enrollment ||
    trainingMarkProblem(
      {
        personId: seat.personId,
        participantType: seat.participantType,
        onCourseSession: trip.courseId !== null,
        departureStartsAt: trip.startsAt,
      },
      enrollment,
    ) ||
    !(await teachesSessionAsRostered(tx, {
      shopId: input.shopId,
      tripId: enrollment.tripId,
      personId: teacher.personId,
    }))
  )
    return { ok: false };
  const sessionCrew =
    (await trustedCrewOfTrips(tx, input.shopId, [enrollment.tripId])).get(enrollment.tripId) ?? [];
  if (
    !sessionCrew.some(
      (member) => member.personId === teacher.personId && inWaterCrewRole(member) === "instructor",
    )
  )
    return { ok: false };
  await tx
    .update(bookings)
    .set({
      trainingPlanInstructorPersonId: teacher.personId,
      trainingPlanByPersonId: input.actorPersonId,
      trainingPlanAt: updatedAt,
    })
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        eq(bookings.id, bookingId),
      ),
    );
  return { ok: true };
}

/** Staff planning only; these assignments never establish an actual in-water group. */
export async function setTrainingPlanAssignment(
  db: AppDb,
  input: PlanInput,
): Promise<{ ok: boolean }> {
  return db.transaction(async (tx) => {
    // The same shop lock as boarding evidence prevents an erasure/merge from
    // finishing its personal-data sweep before this plan is written.
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
    // A plan names the crew; a crew change must not interleave with it.
    await lockCrewSchedule(tx, input.shopId, "plan");
    const roles = await loadActiveStaffRoles(tx, input.shopId, input.actorPersonId);
    if (!roles || !can(roles, "configureTrips")) return { ok: false };
    const [trip] = await tx
      .select({
        id: tripsWithDeleted.id,
        status: tripsWithDeleted.status,
        endsAt: tripsWithDeleted.endsAt,
        startsAt: tripsWithDeleted.startsAt,
        courseId: tripsWithDeleted.courseId,
      })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!trip || trip.status === "cancelled" || hasReturned(trip.endsAt, nowDate()))
      return { ok: false };
    if (input.instructorPersonId === null) {
      await clearPlan(tx, input);
      return { ok: true };
    }
    const rows = await tx
      .select({
        personId: tripAssignments.personId,
        tripRole: tripAssignments.tripRole,
        role: personRoles.role,
        assignedBy: tripAssignments.assignedByPersonId,
      })
      .from(tripAssignments)
      .innerJoin(people, eq(people.id, tripAssignments.personId))
      .leftJoin(personRoles, eq(personRoles.personId, people.id))
      .where(
        and(
          eq(tripAssignments.tripId, input.tripId),
          eq(people.shopId, input.shopId),
          isNull(people.anonymizedAt),
        ),
      );
    const crew = groupCrewAssignments(rows);
    const trusted = (personId: string) =>
      rows.some(
        (row) =>
          row.personId === personId && row.assignedBy !== null && row.assignedBy !== personId,
      );
    const teacher = crew.find((member) => member.personId === input.instructorPersonId);
    if (!teacher || !trusted(teacher.personId) || inWaterCrewRole(teacher) !== "instructor")
      return { ok: false };
    const departureCrew =
      (await trustedCrewOfTrips(tx, input.shopId, [input.tripId])).get(input.tripId) ?? [];
    if (
      !departureCrew.some(
        (member) =>
          member.personId === teacher.personId && inWaterCrewRole(member) === "instructor",
      )
    )
      return { ok: false };
    const context = { crew, departureCrew, trusted, teacher, updatedAt: nowDate() };
    return input.subject.kind === "assistant"
      ? planForAssistant(tx, input, input.subject.personId, context)
      : planForStudent(tx, input, input.subject.bookingId, trip, context);
  });
}

export async function readTrainingPlan(db: DbExecutor, shopId: string, tripId: string) {
  const [assistants, students] = await queryAll(db, [
    () =>
      db
        .select({
          assistantPersonId: tripAssignments.personId,
          instructorPersonId: tripAssignments.trainingPlanInstructorPersonId,
        })
        .from(tripAssignments)
        .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
        .where(
          and(
            eq(trips.shopId, shopId),
            eq(trips.id, tripId),
            isNotNull(tripAssignments.trainingPlanInstructorPersonId),
          ),
        ),
    () =>
      db
        .select({
          bookingId: bookings.id,
          instructorPersonId: bookings.trainingPlanInstructorPersonId,
        })
        .from(bookings)
        .innerJoin(trips, eq(trips.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(trips.shopId, shopId),
            eq(trips.id, tripId),
            isNotNull(bookings.trainingPlanInstructorPersonId),
          ),
        ),
  ]);
  return { assistants, students };
}
