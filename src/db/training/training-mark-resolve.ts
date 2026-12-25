import {
  and,
  asc,
  countDistinct,
  eq,
  getViewSelectedFields,
  inArray,
  isNotNull,
  ne,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { recountApplies, rollCallProjectionForDb } from "@/db/boarding/roll-call-causal-store";
import { oldestMarkFirst } from "@/db/boarding/roll-call-order";
import type { DbExecutor } from "@/db/client";
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
import {
  bookings,
  courses,
  crewMarks,
  diveSites,
  includingDeleted,
  personRoles,
  tripAssignments,
  tripDives,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { rollCallCurrentDayIndex, rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { groupCrewAssignments } from "@/lib/crew-and-boats/crew-roles";
import { trainingCourseRatioRule } from "@/lib/training/course-ratios";
import {
  type CrewMember,
  type TrainingDiveCourse,
  type TrainingDiveReach,
  type TrainingMarkEnrollment,
  type TrainingMarkSeat,
  type TrainingMarkState,
  trainingDiveReach,
  trainingMarkProblem,
  trainingRoom,
} from "@/lib/training/training-mark";

/**
 * **The one resolver from a marked seat to its enrollment**. Readiness, the forms page, the
 * signature and
 * the paper record, the guardian's half and the link a staffer sends all ask
 * here, so no reader can follow a mark another one refuses.
 *
 * Split from `./training-marks` (the writers and the roster's view) so
 * `./course-forms` can read it without importing the module that reads
 * course forms back.
 */

/** A marked enrollment as the readers need it, beside what the rule reads. */
export type TrainingEnrollmentRow = TrainingMarkEnrollment & {
  bookingId: string;
  tripId: string;
  sessionStartsAt: Date;
  /** The course seat's booker said "Under 18". */
  minorDeclared: boolean;
  /** The course's title, or the session's when the course row is gone. */
  courseTitle: string;
  /**
   * What the course says about levels, and its agency for the ratio;
   * `undefined` when the course row is gone.
   */
  course: (TrainingDiveCourse & { agency: string; sourceTemplateSlug?: string | null }) | undefined;
};

/**
 * The bookings these ids name **at this shop**, on a departure that is not
 * deleted, keyed by id. An id that is another shop's, or on a deleted
 * departure, is simply absent, which the rule reads as `enrollment_missing`.
 */
export async function readTrainingEnrollments(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, TrainingEnrollmentRow>> {
  const result = new Map<string, TrainingEnrollmentRow>();
  if (bookingIds.length === 0) return result;
  const rows = await db
    .select({
      bookingId: bookings.id,
      personId: bookings.personId,
      status: bookings.status,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      minorDeclaredAt: bookings.minorDeclaredAt,
      participantType: bookings.participantType,
      tripId: trips.id,
      tripTitle: trips.title,
      tripStatus: trips.status,
      courseId: trips.courseId,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      courseTitle: courses.title,
      courseRowId: courses.id,
      courseMinimumLevel: courses.minimumCertificationLevel,
      courseCertifiesLevel: courses.certifiesLevel,
      courseSourceTemplateSlug: courses.sourceTemplateSlug,
      courseIsIntro: courses.isIntroCourse,
      courseAgency: courses.agency,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.id, [...new Set(bookingIds)]),
        eq(trips.shopId, shopId),
      ),
    );
  for (const row of rows) {
    result.set(row.bookingId, {
      bookingId: row.bookingId,
      personId: row.personId,
      status: row.status,
      identityHeld: row.identityUnconfirmedAt !== null,
      participantType: row.participantType,
      courseId: row.courseId,
      departureCanceled: row.tripStatus === "cancelled",
      sessionEndsAt: row.endsAt,
      tripId: row.tripId,
      sessionStartsAt: row.startsAt,
      minorDeclared: row.minorDeclaredAt !== null,
      courseTitle: row.courseTitle ?? row.tripTitle,
      course:
        row.courseRowId === null
          ? undefined
          : {
              minimumLevel: row.courseMinimumLevel,
              certifiesLevel: row.courseCertifiesLevel,
              sourceTemplateSlug: row.courseSourceTemplateSlug,
              intro: row.courseIsIntro ?? false,
              agency: row.courseAgency ?? "",
            },
    });
  }
  return result;
}

/** A marked seat, as a reader holds it. */
export type MarkedSeat = {
  bookingId: string;
  /** The seat's own departure, whose crew says whether the course's instructor is aboard. */
  tripId: string;
  enrollmentBookingId: string;
  seat: TrainingMarkSeat;
};

/**
 * Each of these departures' crew a training dive may count on, one entry per
 * person, read the way the course ratio reads it (`tripCourseCrewCounts`):
 * every assignment with every standing role, so the per-trip role decides.
 * Only an assignment **someone else** made counts (the rule of `teachesSessionAsRostered`), and on
 * a departure, nobody
 * the departure's crew count has marked not aboard.
 */
export async function trustedCrewOfTrips(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, CrewMember[]>> {
  const byTrip = new Map<string, CrewMember[]>();
  if (tripIds.length === 0) return byTrip;
  const ids = [...new Set(tripIds)];
  const [rows, counted] = await queryAll(db, [
    () =>
      db
        .select({
          tripId: tripAssignments.tripId,
          personId: tripAssignments.personId,
          tripRole: tripAssignments.tripRole,
          role: personRoles.role,
        })
        .from(tripAssignments)
        .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
        .leftJoin(personRoles, eq(personRoles.personId, tripAssignments.personId))
        .where(
          and(
            eq(trips.shopId, shopId),
            inArray(tripAssignments.tripId, ids),
            isNotNull(tripAssignments.assignedByPersonId),
            ne(tripAssignments.assignedByPersonId, tripAssignments.personId),
          ),
        )
        // Stable input for crew grouping and its role list; the training-room
        // allocator also makes its own person-id tie-break explicit.
        .orderBy(
          asc(tripAssignments.tripId),
          asc(tripAssignments.personId),
          asc(tripAssignments.tripRole),
          asc(personRoles.role),
        ),
    () =>
      db
        .select({
          event: getViewSelectedFields(crewMarks),
          day: rollCallDayIndex(crewMarks),
          currentDay: rollCallCurrentDayIndex(crewMarks),
        })
        .from(crewMarks)
        .where(and(eq(crewMarks.shopId, shopId), inArray(crewMarks.tripId, ids)))
        .orderBy(...oldestMarkFirst(crewMarks)),
  ]);
  // The latest crew-count mark per (trip, person): "not boarded" keeps them off.
  const latest = new Map<string, string>();
  const projection = await rollCallProjectionForDb(db, counted, { allSubjectEvents: true });
  for (const { event } of projection.rows) {
    if (event.crewPersonId && event.checkpoint === "departure")
      latest.set(`${event.tripId}:${event.crewPersonId}`, event.status);
  }
  for (const { event, currentDay } of counted) {
    if (
      event.crewPersonId &&
      recountApplies(projection.recount, {
        shopId: event.shopId,
        tripId: event.tripId,
        subjectId: `crew:${event.crewPersonId}`,
        checkpoint: "departure",
        day: currentDay,
      })
    )
      latest.set(`${event.tripId}:${event.crewPersonId}`, "not_boarded");
  }
  const rowsByTrip = new Map<string, typeof rows>();
  for (const row of rows) {
    if (latest.get(`${row.tripId}:${row.personId}`) === "not_boarded") continue;
    const list = rowsByTrip.get(row.tripId) ?? [];
    list.push(row);
    rowsByTrip.set(row.tripId, list);
  }
  for (const [tripId, list] of rowsByTrip) byTrip.set(tripId, groupCrewAssignments(list));
  return byTrip;
}

/** A (departure, course session) pair, with the course whose ratio applies. */
type AboardPair = {
  departureTripId: string;
  sessionTripId: string;
  course: TrainingEnrollmentRow["course"];
};

/** The ratio rule a course carries, or null when none is known (fail closed). */
export function ratioRuleOf(course: TrainingEnrollmentRow["course"]) {
  return trainingCourseRatioRule(course ?? null);
}

/** What `trainingDiveRoom` found for one (departure, session) pair. */
export type TrainingRoom = {
  /** The departure's marked seats within the room its instructors have, across every session. */
  seated: ReadonlySet<string>;
  /** Marked seats whose course has an instructor aboard but no room under the ratio. */
  overRatio: ReadonlySet<string>;
  /** One more marked seat of this session's course would fit without unseating another. */
  spare: boolean;
};

/**
 * **How many of the courses' students this departure can carry as training
 * dives**, keyed by `aboardKey`. The room is
 * the departure's, not the session's: the course's instructors aboard
 * (`courseInstructorIdsAboard`), and every marked seat of every session on
 * the departure drawing on the same instructors. Tighter course ratios are
 * allocated first, with oldest marks breaking ties (`trainingRoom`), so a
 * later restrictive mark cannot leave earlier looser marks over its cap. No
 * assistant bonus is counted because actual underwater groups are unknown.
 * A course with no known ratio (`trainingCourseRatioRule`) has no room at all:
 * its seats keep the departure's level.
 */
export async function trainingDiveRoom(
  db: DbExecutor,
  shopId: string,
  pairs: readonly AboardPair[],
): Promise<Map<string, TrainingRoom>> {
  const room = new Map<string, TrainingRoom>();
  if (pairs.length === 0) return room;
  const enrollmentSeats = alias(bookings, "training_room_enrollments");
  const enrollmentTrips = alias(includingDeleted(tripsWithDeleted), "training_room_sessions");
  const marked = await db
    .select({
      id: bookings.id,
      departureTripId: bookings.tripId,
      sessionTripId: enrollmentSeats.tripId,
      courseRowId: courses.id,
      courseMinimumLevel: courses.minimumCertificationLevel,
      courseCertifiesLevel: courses.certifiesLevel,
      courseSourceTemplateSlug: courses.sourceTemplateSlug,
      courseIsIntro: courses.isIntroCourse,
      courseAgency: courses.agency,
    })
    .from(bookings)
    .innerJoin(
      enrollmentSeats,
      and(
        eq(enrollmentSeats.id, bookings.trainingEnrollmentBookingId),
        eq(enrollmentSeats.shopId, shopId),
      ),
    )
    .innerJoin(enrollmentTrips, eq(enrollmentTrips.id, enrollmentSeats.tripId))
    .leftJoin(courses, and(eq(courses.id, enrollmentTrips.courseId), eq(courses.shopId, shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.tripId, [...new Set(pairs.map((pair) => pair.departureTripId))]),
        seatNotCancelled,
        isNotNull(bookings.trainingMarkedAt),
      ),
    )
    .orderBy(...unshownOrder(asc(bookings.trainingMarkedAt), asc(bookings.id)));
  const crew = await trustedCrewOfTrips(db, shopId, [
    ...pairs.flatMap((pair) => [pair.departureTripId, pair.sessionTripId]),
    ...marked.map((row) => row.sessionTripId),
  ]);
  for (const pair of pairs) {
    const key = aboardKey(pair.departureTripId, pair.sessionTripId);
    if (room.has(key)) continue;
    const onDeparture = marked.filter((row) => row.departureTripId === pair.departureTripId);
    const sessionIds = new Set([
      pair.sessionTripId,
      ...onDeparture.map((row) => row.sessionTripId),
    ]);
    room.set(
      key,
      trainingRoom({
        marked: onDeparture.map((row) => ({
          id: row.id,
          sessionTripId: row.sessionTripId,
          rule:
            row.courseRowId === null
              ? null
              : trainingCourseRatioRule({
                  agency: row.courseAgency ?? "",
                  minimumLevel: row.courseMinimumLevel,
                  certifiesLevel: row.courseCertifiesLevel,
                  intro: row.courseIsIntro ?? false,
                  sourceTemplateSlug: row.courseSourceTemplateSlug,
                }),
        })),
        candidate: {
          id: `${key}:next`,
          sessionTripId: pair.sessionTripId,
          rule: ratioRuleOf(pair.course),
        },
        sessionCrew: new Map([...sessionIds].map((id) => [id, crew.get(id) ?? []])),
        departureCrew: crew.get(pair.departureTripId) ?? [],
      }),
    );
  }
  return room;
}

/** Whether this marked seat is within the room `trainingDiveRoom` found. */
export function seatWithinRoom(room: TrainingRoom | undefined, bookingId: string): boolean {
  return room?.seated.has(bookingId) ?? false;
}

export function aboardKey(departureTripId: string, sessionTripId: string): string {
  return `${departureTripId}:${sessionTripId}`;
}

/**
 * Whether each marked seat's mark stands, by seat booking id. Every seat
 * handed in has an entry: a mark this cannot prove is `valid: false`, never
 * absent.
 */
export async function resolveTrainingMarks(
  db: DbExecutor,
  shopId: string,
  seats: readonly MarkedSeat[],
): Promise<Map<string, TrainingMarkState>> {
  const result = new Map<string, TrainingMarkState>();
  if (seats.length === 0) return result;
  const enrollments = await readTrainingEnrollments(
    db,
    shopId,
    seats.map((seat) => seat.enrollmentBookingId),
  );
  const standing = seats.flatMap(({ tripId, enrollmentBookingId, seat }) => {
    const enrollment = enrollments.get(enrollmentBookingId) ?? null;
    return enrollment && trainingMarkProblem(seat, enrollment) === null
      ? [{ departureTripId: tripId, sessionTripId: enrollment.tripId, course: enrollment.course }]
      : [];
  });
  const room = await trainingDiveRoom(db, shopId, standing);
  for (const { bookingId, tripId, enrollmentBookingId, seat } of seats) {
    const enrollment = enrollments.get(enrollmentBookingId) ?? null;
    const problem = trainingMarkProblem(seat, enrollment);
    result.set(
      bookingId,
      problem || !enrollment
        ? { valid: false, problem: problem ?? "enrollment_missing" }
        : {
            valid: true,
            enrollmentBookingId,
            enrollmentTripId: enrollment.tripId,
            enrollmentMinorDeclared: enrollment.minorDeclared,
            enrollmentCourseTitle: enrollment.courseTitle,
            enrollmentCourse: enrollment.course && {
              minimumLevel: enrollment.course.minimumLevel,
              certifiesLevel: enrollment.course.certifiesLevel,
              intro: enrollment.course.intro,
            },
            courseInstructorAboard: seatWithinRoom(
              room.get(aboardKey(tripId, enrollment.tripId)),
              bookingId,
            ),
            overRatio:
              room.get(aboardKey(tripId, enrollment.tripId))?.overRatio.has(bookingId) ?? false,
          },
    );
  }
  return result;
}

/**
 * Whether this person is rostered as an instructor on this departure **by
 * someone else** (build review T2): an assignment, or a role, they gave
 * themselves — or one nobody is recorded as giving — proves nothing about who
 * teaches the session, so it fails closed.
 */
export async function teachesSessionAsRostered(
  tx: DbExecutor,
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
): Promise<boolean> {
  const rows = await tx
    .select({ tripRole: tripAssignments.tripRole, role: personRoles.role })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .leftJoin(
      personRoles,
      and(eq(personRoles.personId, tripAssignments.personId), eq(personRoles.role, "instructor")),
    )
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(tripAssignments.tripId, tripId),
        eq(tripAssignments.personId, personId),
        isNotNull(tripAssignments.assignedByPersonId),
        ne(tripAssignments.assignedByPersonId, personId),
      ),
    );
  return rows.some((row) =>
    row.tripRole === null ? row.role === "instructor" : row.tripRole === "instructor",
  );
}

/**
 * **How far a training mark lowers on this departure** (`trainingDiveReach`), from its planned
 * dives and the distinct dive sites
 * it visits, exactly as readiness counts them.
 */
export async function trainingDiveReachOn(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TrainingDiveReach | null> {
  return (await trainingDiveReachesOn(db, shopId, [tripId])).get(tripId) ?? null;
}

export async function trainingDiveReachesOn(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, TrainingDiveReach>> {
  const ids = [...new Set(tripIds)];
  if (ids.length === 0) return new Map();
  const [planned, visited] = await queryAll(db, [
    () =>
      db
        .select({ id: trips.id, plannedDives: trips.plannedDives })
        .from(trips)
        .where(and(inArray(trips.id, ids), eq(trips.shopId, shopId))),
    () =>
      db
        .select({ tripId: tripDives.tripId, sites: countDistinct(tripDives.diveSiteId) })
        .from(tripDives)
        .innerJoin(diveSites, eq(diveSites.id, tripDives.diveSiteId))
        .where(and(inArray(tripDives.tripId, ids), eq(diveSites.shopId, shopId)))
        .groupBy(tripDives.tripId),
  ]);
  const plannedOn = new Map(planned.map((row) => [row.id, row.plannedDives]));
  const sitesOn = new Map(visited.map((row) => [row.tripId, Number(row.sites)]));
  return new Map(
    ids.flatMap((id) => {
      const reach = trainingDiveReach(plannedOn.get(id), sitesOn.get(id) ?? 0);
      return reach === null ? [] : [[id, reach] as const];
    }),
  );
}

/**
 * **The courses a staff mark could make this departure answer to**, for the
 * sale. Readiness lowers a standing mark's level to its
 * course's minimum (`trainingDiveRequiredLevel`) while an instructor of the
 * course is aboard for the seat, and the sale must never refuse a seat
 * readiness would clear. So for a diver about to buy a seat on `departure`:
 * each of their course seats a mark could name (`trainingMarkProblem` finds
 * nothing, the course row is readable) whose course has room aboard
 * `departure` for one more marked seat (`trainingDiveRoom`). Never a mark:
 * the seat still boards on the departure's level until staff mark it.
 */
export async function markableTrainingDives(
  db: DbExecutor,
  shopId: string,
  personId: string,
  departure: { id: string; startsAt: Date },
): Promise<TrainingDiveCourse[]> {
  const [markable] = await markableTrainingDivesFor(db, shopId, [{ personId, departure }]);
  return markable ?? [];
}

export async function markableTrainingDivesFor(
  db: DbExecutor,
  shopId: string,
  candidates: readonly { personId: string; departure: { id: string; startsAt: Date } }[],
): Promise<TrainingDiveCourse[][]> {
  // Readiness lowers nothing where a mark has no reach (`trainingDiveReach`),
  // so the sale counts on a mark only where it has one.
  // How far it lowers there, the sale reads from the same function.
  const reaches = await trainingDiveReachesOn(
    db,
    shopId,
    candidates.map(({ departure }) => departure.id),
  );
  const reached = candidates.filter(({ departure }) => reaches.has(departure.id));
  if (reached.length === 0) return candidates.map(() => []);
  const seats = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.personId, [...new Set(reached.map(({ personId }) => personId))]),
        seatNotCancelled,
        eq(trips.shopId, shopId),
        isNotNull(trips.courseId),
      ),
    );
  if (seats.length === 0) return candidates.map(() => []);
  const enrollments = await readTrainingEnrollments(
    db,
    shopId,
    seats.map((seat) => seat.id),
  );
  const enrollmentsOf = Map.groupBy(enrollments.values(), (enrollment) => enrollment.personId);
  const markable = candidates.map(({ personId, departure }) =>
    reaches.has(departure.id)
      ? (enrollmentsOf.get(personId) ?? []).filter(
          (enrollment) =>
            enrollment.course !== undefined &&
            enrollment.tripId !== departure.id &&
            trainingMarkProblem(
              {
                personId,
                participantType: "diver",
                onCourseSession: false,
                departureStartsAt: departure.startsAt,
              },
              enrollment,
            ) === null,
        )
      : [],
  );
  const room = await trainingDiveRoom(
    db,
    shopId,
    candidates.flatMap(({ departure }, index) =>
      (markable[index] ?? []).map((enrollment) => ({
        departureTripId: departure.id,
        sessionTripId: enrollment.tripId,
        course: enrollment.course,
      })),
    ),
  );
  return candidates.map(({ departure }, index) =>
    (markable[index] ?? []).flatMap((enrollment) => {
      const fits = room.get(aboardKey(departure.id, enrollment.tripId))?.spare === true;
      return fits && enrollment.course
        ? [
            {
              minimumLevel: enrollment.course.minimumLevel,
              certifiesLevel: enrollment.course.certifiesLevel,
              intro: enrollment.course.intro,
            },
          ]
        : [];
    }),
  );
}
