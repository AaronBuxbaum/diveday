import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  getTripRequirements,
  getTripSiteRequirement,
  tripRequirementsFor,
} from "@/db/boarding/readiness";
import {
  readCertificationEvidence,
  readCertificationEvidenceFor,
} from "@/db/certifications/certification-evidence";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import {
  cards,
  courses,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  shops,
  tripAssignments,
  trips,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import {
  markableTrainingDives,
  markableTrainingDivesFor,
  trainingDiveReachesOn,
  trainingDiveReachOn,
} from "@/db/training/training-mark-resolve";
import { type ShopTrip, tripOwnedBy } from "@/db/trips/trip-of-shop";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import type { BookingActor } from "@/lib/bookings/booking-gates";
import { isDiver, type ParticipantType } from "@/lib/bookings/participant-types";
import {
  decideTripAdmission,
  type SelfDeclaration,
  type TripAdmission,
  type TripAdmissionEvidence,
} from "@/lib/bookings/trip-admission";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import { countInWaterCrew, groupCrewAssignments } from "@/lib/crew-and-boats/crew-roles";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  type CourseAdmissionRefusal,
  type CourseAdmissionRule,
  type CourseCrew,
  type CourseDiver,
  courseStudentCap,
  decideCourseAdmission,
} from "@/lib/training/course-admission";
import { inTrainingBefore } from "@/lib/training/in-training";
import type { TrainingDiveCourse } from "@/lib/training/training-mark";
import type { TripDiveMode } from "@/lib/trips/trip-details";
import { requirementDemandsNothing, unionRequirements } from "@/lib/waivers/requirement";

/**
 * The instructors and certified assistants currently assigned to a trip, as the
 * ratio rules count them — `countInWaterCrew` (src/lib/crew-and-boats/crew-roles.ts) is the one
 * definition of that, shared with Today, the staffing window, and the trip page.
 * One query for every seat-granting path, so the undo of a roster removal can
 * never read a looser crew than the booking that preceded it. Exported for the
 * counter's other seat-granting undo, `undoBookingNoShow` (src/features/boarding/no-show.ts):
 * a second copy of this query is a second chance for the two undos to disagree
 * about who is in the water.
 *
 * **The roster's claim, deliberately — not the supervision claim.** The
 * staffing week and the trip page read each professional's
 * recorded ratings (`courseCrewCountsByTrip`, src/db/training/course-crew-counts.ts), so a lapsed
 * instructor stops counting there. This passes no `lapsedRungs`, so the sale
 * gate, the seat cap and the no-show hand-back go on counting them: H-20260825-staff-credentials-renewal-clock
 * (docs/product/human-decisions/README.md) closed new-sale refusal on a locally
 * recorded renewal date, and a later ruling reopened only the ratio. A
 * shop whose instructor renewed last week and has not updated DiveDay does
 * not lose a sale on Saturday morning; it sees the gap, worded, on the
 * surfaces where it can fix the record.
 */
export async function tripCourseCrewCounts(tx: DbExecutor, trip: ShopTrip): Promise<CourseCrew> {
  const { shopId, tripId } = trip;
  const crews = await tripCourseCrewCountsFor(tx, shopId, [tripId]);
  return crews.get(tripId) ?? NO_COURSE_SESSION.crew; // mutation-ok: a crew is an object, so ?? and || agree
}

export async function tripCourseCrewCountsFor(
  tx: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, CourseCrew>> {
  if (tripIds.length === 0) return new Map();
  // Every assignment, not only those whose holder has an in-water role: the
  // per-trip role is read off the assignment row, so a `left join` keeps a
  // rostered captain visible to the rule that decides they count for nothing.
  const crew = await tx
    .select({
      tripId: tripAssignments.tripId,
      personId: tripAssignments.personId,
      tripRole: tripAssignments.tripRole,
      role: personRoles.role,
    })
    .from(tripAssignments)
    .leftJoin(personRoles, eq(personRoles.personId, tripAssignments.personId))
    .where(
      and(
        inArray(tripAssignments.tripId, [...tripIds]),
        tripOwnedBy(tripAssignments.tripId, shopId),
      ),
    );
  return new Map(
    [...Map.groupBy(crew, (row) => row.tripId)].map(([tripId, assigned]) => [
      tripId,
      countInWaterCrew(groupCrewAssignments(assigned)),
    ]),
  );
}

/**
 * **How many students this departure's course crew may seat**, the one measure
 * the wait-list join and the roll read: null when the departure
 * is no course session or its course carries no ratio, 0 when no instructor is
 * rostered (the sale refuses `course_unstaffed`), otherwise
 * `courseSeatCapacity` over the rostered crew (`courseStudentCap`). The sale
 * reads the same rows inside its own lock (`readCourseSession`).
 */
export async function courseStudentSeatCap(
  tx: DbExecutor,
  trip: CourseSessionTrip,
): Promise<number | null> {
  const session = await readCourseSession(tx, trip);
  return courseStudentCap(session.course, session.crew);
}

/** What a departure that is no course session reads as: no rule, no crew. */
const NO_COURSE_SESSION: { course: null; crew: CourseCrew } = {
  course: null,
  crew: { instructorCount: 0, assistantCount: 0 },
};

/**
 * The departure facts a course session's rule reads. `diveMode` is the
 * caller's locked trip row's, not a second read: a pool session of an intro
 * course takes the confined-water figure.
 */
type CourseSessionTrip = {
  id: string;
  shopId: string;
  courseId: string | null;
  diveMode: TripDiveMode;
};

/**
 * **A course session's rule and rostered crew**, the rows every door hands
 * `decideCourseAdmission` (`src/lib/training/course-admission.ts`). Read under the
 * caller's trip-row lock, so a crew edit and a seat serialize. A departure
 * that is no course session, or whose course row this shop cannot see, reads
 * as no rule at all, and the course gates stand down.
 */
export type CourseSessionRead = { course: CourseAdmissionRule | null; crew: CourseCrew };

export async function readCourseSession(
  tx: DbExecutor,
  trip: CourseSessionTrip,
): Promise<CourseSessionRead> {
  if (!trip.courseId) return NO_COURSE_SESSION;
  const [course] = await tx
    .select({
      agency: courses.agency,
      isIntroCourse: courses.isIntroCourse,
      minimumCertificationLevel: courses.minimumCertificationLevel,
      minimumAge: courses.minimumAge,
    })
    .from(courses)
    .where(and(eq(courses.id, trip.courseId), eq(courses.shopId, trip.shopId)))
    .limit(1);
  if (!course) return NO_COURSE_SESSION;
  return {
    course: { ...course, poolSession: trip.diveMode === "pool" },
    crew: await tripCourseCrewCounts(tx, { shopId: trip.shopId, tripId: trip.id }),
  };
}

export type TripRequirementReads = [
  Awaited<ReturnType<typeof getTripRequirements>> | null,
  Awaited<ReturnType<typeof getTripSiteRequirement>>,
];

export function readTripRequirements(tx: DbExecutor, shopId: string, tripId: string) {
  return queryAll(tx, [
    () => getTripRequirements(tx, shopId, tripId),
    () => getTripSiteRequirement(tx, shopId, tripId),
  ]);
}

/**
 * The trip's *own* certification/specialty/nitrox gate, read for one diver
 * (DOM-M6). Composes the trip's requirement row with every dive site the
 * itinerary visits, exactly as readiness does, then asks
 * `decideTripAdmission` (src/lib/bookings/trip-admission.ts) whether the seat is
 * possible at all — see that module for why "possible at all" is a narrower
 * question than "cleared to board".
 *
 * Fails closed on an unreadable requirement: both lookups run inside the
 * booking transaction, so a query that throws aborts the whole thing and no
 * seat is written. A refusal is never silent — it comes back as
 * `trip_prerequisite` with the unmet requirement attached.
 *
 * `person` is undefined for a walk-in whose row hasn't been written yet; that
 * diver has no evidence at this shop by construction, which is precisely the
 * unknown-diver case admission admits.
 *
 * A trip with a course short-circuits the whole thing, reads included: on a
 * training session the course's own gate above is the admission rule, so there
 * is nothing here to read (see `TripAdmissionInput.courseSession`).
 */
export async function tripAdmissionFor(
  tx: DbExecutor,
  seat: {
    shopId: string;
    trip: { id: string; courseId: string | null };
    person: { id: string } | undefined;
    identityUnconfirmed: boolean;
    /** What the booker said about themselves on this submission, if the form asked. */
    declared?: SelfDeclaration;
    /** A seat that is not a diver's is asked for no card, so nothing is read for it. */
    participantType?: ParticipantType;
    /** A party's one read of the trip's own requirements, shared by every seat. */
    tripRequirements?: () => Promise<TripRequirementReads>;
  },
): Promise<TripAdmission> {
  const { shopId, person, identityUnconfirmed, declared, tripRequirements } = seat;
  const { participantType = "diver" } = seat;
  const tripId = seat.trip.id;
  if (!isDiver(participantType)) {
    return decideTripAdmission({
      requirement: null,
      siteRequirement: null,
      evidence: NO_EVIDENCE,
      participantType,
    });
  }
  if (seat.trip.courseId) {
    return decideTripAdmission({
      requirement: null,
      siteRequirement: null,
      evidence: NO_EVIDENCE,
      courseSession: true,
      participantType,
    });
  }
  // `queryAll`, not `Promise.all`: every caller of this gate reaches it inside
  // `createBookingRecord`'s transaction, which is one pinned client. See
  // `queryAll` in `src/db/platform/query-helpers.ts`.
  const [requirement, siteRequirement] = await (tripRequirements?.() ??
    readTripRequirements(tx, shopId, tripId));
  const demandsSomething = !requirementDemandsNothing(
    unionRequirements(requirement, siteRequirement),
  );
  // The three evidence reads are skipped entirely when the trip demands
  // nothing or the diver is unknown to it — neither case can produce a
  // refusal, and every booking in the product would otherwise pay for them.
  const evidence: TripAdmissionEvidence =
    person && !identityUnconfirmed && demandsSomething
      ? {
          ...(await readCertificationEvidence(tx, shopId, person.id)),
          levelsInTraining: await levelsInTrainingBefore(tx, shopId, person.id, tripId),
          trainingDives: await trainingDivesOn(tx, shopId, person.id, tripId),
          // How far a mark lowers here, as readiness reads it.
          trainingDiveReach: (await trainingDiveReachOn(tx, shopId, tripId)) ?? "site",
        }
      : NO_EVIDENCE;
  // A declaration about a person whose identity did not match is not about
  // *them* (H-20260724-one-person-per-email) — the same reason their cards are not read here.
  const stated = identityUnconfirmed || !demandsSomething ? undefined : declared;
  return decideTripAdmission({
    requirement,
    siteRequirement,
    evidence,
    identityUnconfirmed,
    declared: stated,
    participantType,
  });
}

export async function tripAdmissionsFor(
  db: DbExecutor,
  shopId: string,
  seats: readonly {
    personId: string;
    trip: { id: string; courseId: string | null; startsAt: Date };
  }[],
): Promise<TripAdmission[]> {
  const requirements = await tripRequirementsFor(db, shopId, [
    ...new Set(seats.filter(({ trip }) => !trip.courseId).map(({ trip }) => trip.id)),
  ]);
  const gateOf = ({ id }: { id: string }) => ({
    requirement: requirements.own.get(id) ?? null, // mutation-ok: a requirement is a row, never falsy
    siteRequirement: requirements.site.get(id) ?? null, // mutation-ok: a requirement is a row, never falsy
  });
  const gated = seats.filter(({ trip }) => {
    const { requirement, siteRequirement } = gateOf(trip);
    return !requirementDemandsNothing(unionRequirements(requirement, siteRequirement));
  });
  const personIds = [...new Set(gated.map(({ personId }) => personId))];
  const [cardsOf, training, reaches, trainingDives] = await queryAll(db, [
    () => readCertificationEvidenceFor(db, shopId, personIds),
    () => listCourseSeatsInTraining(db, shopId, personIds),
    () =>
      trainingDiveReachesOn(
        db,
        shopId,
        gated.map(({ trip }) => trip.id),
      ),
    () =>
      markableTrainingDivesFor(
        db,
        shopId,
        gated.map(({ personId, trip }) => ({ personId, departure: trip })),
      ),
  ]);
  const trainingOf = Map.groupBy(training, (seat) => seat.personId);
  const divesOf = new Map(gated.map((seat, index) => [seat, trainingDives[index]]));
  const now = nowDate();
  return seats.map((seat) => {
    const { personId, trip } = seat;
    return decideTripAdmission({
      ...gateOf(trip),
      evidence: {
        ...(cardsOf.get(personId) ?? NO_EVIDENCE), // mutation-ok: evidence is an object, never falsy
        levelsInTraining: inTrainingBefore(trainingOf.get(personId) ?? [], trip, now).map(
          (course) => course.level,
        ),
        trainingDives: divesOf.get(seat) ?? [],
        trainingDiveReach: reaches.get(trip.id) ?? "site", // mutation-ok: a reach is a named word, never empty
      },
      courseSession: trip.courseId !== null,
      participantType: "diver",
    });
  });
}

/**
 * The levels this diver's booked courses certify them at by the time this
 * trip sails (`src/db/training/certifications-in-training.ts`). Admission sells the
 * seat on them; readiness still waits for the card.
 */
async function levelsInTrainingBefore(
  tx: DbExecutor,
  shopId: string,
  personId: string,
  tripId: string,
): Promise<CertificationLevel[]> {
  const [[trip], seats] = await queryAll(tx, [
    () =>
      tx
        .select({ id: trips.id, startsAt: trips.startsAt })
        .from(trips)
        .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
        .limit(1),
    () => listCourseSeatsInTraining(tx, shopId, [personId]),
  ]);
  return trip ? inTrainingBefore(seats, trip, nowDate()).map((course) => course.level) : [];
}

/**
 * The courses a staff training mark could make this departure answer to,
 * with room for the candidate under the shared modeled training room
 *. Admission may consider this
 * candidate-room data at sale time; readiness resolves a saved mark again at
 * boarding. Neither the plan nor this estimate proves actual underwater
 * groups or assistant supervision.
 */
async function trainingDivesOn(
  tx: DbExecutor,
  shopId: string,
  personId: string,
  tripId: string,
): Promise<TrainingDiveCourse[]> {
  const [trip] = await tx
    .select({ id: trips.id, startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  return trip ? markableTrainingDives(tx, shopId, personId, trip) : [];
}

/** What a diver this shop knows nothing about has on file — and what an unread evidence lookup stands in for. */
const NO_EVIDENCE: TripAdmissionEvidence = {
  certifications: [],
  specialtyCertifications: [],
  nitroxCertifications: [],
};

/**
 * **A course session's answer for a seat put on it**: a new sale, a staff
 * move, an undone removal (`restoreBooking`) and an undone no-show
 * (`undoBookingNoShow`) alike. The rows are read under the caller's trip
 * lock, then `decideCourseAdmission`, which asks every door every gate
 *. Null admits, and a departure that is no course
 * session reads nothing past its own trip row.
 */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function courseSeatRefusal(
  tx: DbExecutor,
  input: {
    trip: CourseSessionTrip & { startsAt: Date };
    actor: BookingActor;
    /** Undefined for a walk-in whose row is not written yet. */
    personId: string | undefined;
    student: boolean;
    studentsHeld: number;
    /** A party's one read of the session's rule and crew, shared by every seat. */
    session?: () => Promise<CourseSessionRead>;
  },
): Promise<CourseAdmissionRefusal | null> {
  const { trip, actor, student } = input;
  const session = await (input.session?.() ?? readCourseSession(tx, trip));
  const enrollment =
    session.course && student
      ? await readCourseDiver(tx, trip.shopId, actor, session.course, input.personId, trip.startsAt)
      : { diver: null, courseDate: null };
  return decideCourseAdmission({
    actor,
    course: session.course,
    student,
    crew: session.crew,
    studentsHeld: input.studentsHeld,
    ...enrollment,
  });
}

/**
 * **What a course's enrollment gates know about the student**, read only as
 * far as the course asks: the diver's level cards when it needs one, and
 * their date of birth with the shop's calendar day of the session when an
 * age gate is in play at the staff door. A walk-in with no row yet is no
 * record at all, which the card gate fails closed on and the age gate open.
 */
async function readCourseDiver(
  tx: DbExecutor,
  shopId: string,
  actor: BookingActor,
  course: CourseAdmissionRule,
  personId: string | undefined,
  startsAt: Date,
): Promise<{ diver: CourseDiver | null; courseDate: string | null }> {
  if (!personId) return { diver: null, courseDate: null };
  const levelCards = course.minimumCertificationLevel
    ? await tx
        .select()
        .from(cards)
        .where(
          and(
            eq(cards.kind, "level"),
            eq(cards.shopId, shopId),
            eq(cards.personId, personId),
            isNull(cards.deletedAt),
          ),
        )
        .then((rows) => rows.map(asLevelCard))
    : [];
  if (actor === "public" || !course.minimumAge) {
    return { diver: { cards: levelCards, dateOfBirth: null }, courseDate: null };
  }
  const [row] = await tx
    .select({ dateOfBirth: peopleWithRemoved.dateOfBirth, timezone: shops.timezone })
    .from(includingRemoved(peopleWithRemoved))
    .innerJoin(shops, eq(shops.id, peopleWithRemoved.shopId))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  return {
    diver: { cards: levelCards, dateOfBirth: row?.dateOfBirth ?? null },
    courseDate: row?.dateOfBirth ? calendarDateInTimezone(startsAt, row.timezone) : null,
  };
}
