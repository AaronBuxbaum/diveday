import type { BookingStatus } from "@/db/schema";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { isDiver } from "@/lib/bookings/participant-types";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import { inWaterCrewRole, type TripCrewAssignment } from "@/lib/crew-and-boats/crew-roles";
import {
  type Requirement,
  requirementDemandsNothing,
  unionRequirements,
} from "@/lib/waivers/requirement";
import { type CourseRatioRule, courseRatioCapacity } from "./course-ratios";

/**
 * A training mark (ADR 20261012-course-forms-on-charters-and-counter): a seat on
 * an ordinary departure carries a training dive for one of the diver's course
 * seats. Writer and every reader ask this module whether it still stands; a mark
 * that does not is never read as "no mark": boarding raises `training_mark_invalid`.
 */

/** The marked seat, as the rule reads it. */
export type TrainingMarkSeat = {
  personId: string;
  participantType: ParticipantType;
  /** The seat's own departure is a course session (`trips.course_id` set). */
  onCourseSession: boolean;
  departureStartsAt: Date;
};

/**
 * The course seat the mark names, read under the seat's own shop. Null when no
 * such live booking exists at that shop: another shop's id, a deleted
 * departure, or a row that is gone.
 */
export type TrainingMarkEnrollment = {
  personId: string;
  status: BookingStatus;
  identityHeld: boolean;
  participantType: ParticipantType;
  courseId: string | null;
  departureCanceled: boolean;
  sessionEndsAt: Date;
};

export type TrainingMarkProblem =
  /** The seat is itself on a course session: it is the enrollment, not a training dive. */
  | "seat_on_course_session"
  /** A snorkeler or a rider does not dive, so carries no training dive. */
  | "seat_not_diving"
  | "enrollment_missing"
  | "enrollment_other_person"
  | "enrollment_canceled"
  /** The enrollment is held for staff to confirm who it is (H-20260724-one-person-per-email). */
  | "enrollment_held"
  | "enrollment_not_diving"
  | "not_a_course_session"
  /** The session ends before this departure leaves: the dive is not part of it. */
  | "ends_before_departure";

const ENROLLMENT_STANDS: Record<BookingStatus, boolean> = {
  booked: true,
  no_show: true,
  cancelled: false,
};

/**
 * Whether a mark from `seat` to `enrollment` stands, or the first reason it does
 * not. Never reads the clock: only a fact changing undoes a mark.
 */
export function trainingMarkProblem(
  seat: TrainingMarkSeat,
  enrollment: TrainingMarkEnrollment | null,
): TrainingMarkProblem | null {
  if (seat.onCourseSession) return "seat_on_course_session";
  if (!isDiver(seat.participantType)) return "seat_not_diving";
  if (!enrollment) return "enrollment_missing";
  if (enrollment.personId !== seat.personId) return "enrollment_other_person";
  if (!ENROLLMENT_STANDS[enrollment.status] || enrollment.departureCanceled) {
    return "enrollment_canceled";
  }
  if (enrollment.identityHeld) return "enrollment_held";
  if (!isDiver(enrollment.participantType)) return "enrollment_not_diving";
  if (enrollment.courseId === null) return "not_a_course_session";
  if (enrollment.sessionEndsAt.getTime() < seat.departureStartsAt.getTime()) {
    return "ends_before_departure";
  }
  return null;
}

/**
 * What a reader knows about one marked seat: the enrollment whose forms it is
 * asked, or that the mark no longer stands.
 */
export type TrainingMarkState =
  | {
      valid: true;
      enrollmentBookingId: string;
      enrollmentTripId: string;
      /**
       * The course seat's "Under 18". A reader of the charter seat ORs it with
       * the charter's own, so both seats ask the guardian the same way.
       */
      enrollmentMinorDeclared: boolean;
      /** The course the dive counts toward, as the manifest names it. */
      enrollmentCourseTitle: string;
      /**
       * What the course says about levels, or `undefined` when the course row
       * could not be read: then the seat never takes the course's level,
       * it keeps the charter's.
       */
      enrollmentCourse: TrainingDiveCourse | undefined;
      /** An instructor of the session is aboard for this seat: rostered by someone else, not counted off, within ratio. */
      courseInstructorAboard: boolean;
      /**
       * An instructor of the course is aboard but this seat does not fit under
       * the tightest ratio on them: the seat keeps the departure's level and
       * the manifest says so, not "no instructor aboard".
       */
      overRatio?: boolean;
    }
  | { valid: false; problem: TrainingMarkProblem };

/** One person on a departure's crew, as `groupCrewAssignments` folds them. */
export type CrewMember = TripCrewAssignment & { personId: string };

/**
 * The course's instructors aboard, read as the session's ratio reads them
 * (`inWaterCrewRole`). The caller hands in only trusted crew: rostered by
 * someone else and not counted off the boat.
 */
export function courseInstructorsAboard(
  sessionCrew: readonly CrewMember[],
  departureCrew: readonly CrewMember[],
): number {
  return courseInstructorIdsAboard(sessionCrew, departureCrew).length;
}

/** Who `courseInstructorsAboard` counts, by person. */
export function courseInstructorIdsAboard(
  sessionCrew: readonly CrewMember[],
  departureCrew: readonly CrewMember[],
): string[] {
  const teaches = new Set(
    sessionCrew
      .filter((member) => inWaterCrewRole(member) === "instructor")
      .map((member) => member.personId),
  );
  return departureCrew
    .filter((member) => teaches.has(member.personId) && inWaterCrewRole(member) === "instructor")
    .map((member) => member.personId);
}

/** A marked seat or a candidate for the room: its session, and the ratio of that course, if any. */
export type TrainingRoomSeat = {
  id: string;
  sessionTripId: string;
  /** Null when the course has no ratio we know: the seat is never seated (fail closed). */
  rule: CourseRatioRule | null;
};

/**
 * Whether a departure's marked seats fit the instructors' modeled training loads,
 * tightest ratio first then oldest mark. A bounded backtracking search; no
 * assistant bonus (actual groups are not recorded); a seat whose course has no
 * known ratio blocks coverage for every marked seat. A conservative estimate.
 */
function seatTrainingRoom(
  seats: readonly TrainingRoomSeat[],
  sessionCrew: ReadonlyMap<string, readonly CrewMember[]>,
  departureCrew: readonly CrewMember[],
): { seated: Set<string>; overRatio: Set<string> } {
  // Session rosters do not establish who dives together or which instructor
  // takes an unmodeled seat. No modeled coverage can be proved on this departure.
  if (seats.some((seat) => seat.rule === null)) {
    return { seated: new Set(), overRatio: new Set() };
  }
  const availableFor = (sessionTripId: string) =>
    courseInstructorIdsAboard(sessionCrew.get(sessionTripId) ?? [], departureCrew);
  const instructors = new Set(seats.flatMap((seat) => availableFor(seat.sessionTripId)));
  if (instructors.size === 0) return { seated: new Set(), overRatio: new Set() };
  const sessionsByInstructor = new Map<string, Set<string>>();
  for (const seat of seats) {
    for (const personId of availableFor(seat.sessionTripId)) {
      const sessions = sessionsByInstructor.get(personId) ?? new Set<string>();
      sessions.add(seat.sessionTripId);
      sessionsByInstructor.set(personId, sessions);
    }
  }
  const instructorPreference = (left: string, right: string) =>
    (sessionsByInstructor.get(left)?.size ?? 0) - (sessionsByInstructor.get(right)?.size ?? 0) ||
    (left < right ? -1 : left > right ? 1 : 0);
  const aboardFor = (sessionTripId: string) =>
    availableFor(sessionTripId).sort(instructorPreference);
  // The tightest cap among the seats already on each instructor: a taker's new load must fit it too.
  // Deliberate: a DSD seat caps the same instructor's Open Water seats at the DSD
  // ratio (pinned in `training-mark.test.ts`, "keeps the DSD base cap ...").
  const seated = new Set<string>();
  const overRatio = new Set<string>();
  const orderedSeats = seats
    .map((seat, index) => ({ seat, index, eligible: aboardFor(seat.sessionTripId) }))
    .sort((left, right) => {
      const leftCap = left.seat.rule ? courseRatioCapacity(left.seat.rule, 1, 0) : Infinity;
      const rightCap = right.seat.rule ? courseRatioCapacity(right.seat.rule, 1, 0) : Infinity;
      // Preserve the tighter course and smaller-pool priorities. Within a
      // seat's eligible pool, prefer instructors with fewer marked sessions;
      // person id breaks ties independently of unordered crew query rows.
      return (
        leftCap - rightCap ||
        left.eligible.length - right.eligible.length ||
        left.index - right.index
      );
    });
  const ordered = orderedSeats.map(({ seat, eligible }) => ({
    seat,
    eligible,
    cap: seat.rule
      ? Math.floor(courseRatioCapacity(seat.rule, instructors.size, 0) / instructors.size)
      : 0,
  }));
  const assignment = new Map<string, string>();
  let best = new Map<string, string>();
  let explored = 0;
  // Search is exact up to this fixed work bound. If reached, only a complete
  // assignment already found is trusted; otherwise the best completed partial
  // assignment is returned, which may conservatively undercount seats.
  const searchLimit = 50_000;

  const decisions: boolean[] = [];
  const search = (
    index: number,
    loads: ReadonlyMap<string, number>,
    caps: ReadonlyMap<string, number>,
  ): boolean => {
    explored += 1;
    const seatToPlace = ordered[index];
    if (seatToPlace === undefined) {
      let isBetter = false;
      for (const { seat } of ordered) {
        const current = assignment.has(seat.id);
        const previous = best.has(seat.id);
        if (current !== previous) {
          isBetter = current;
          break;
        }
      }
      // A full assignment is optimal; otherwise keep the lexicographically
      // preferred set of seats (the existing tighter/earlier seat priority).
      if (assignment.size === ordered.length) {
        best = new Map(assignment);
        return true;
      }
      if (isBetter) best = new Map(assignment);
      return false;
    }
    if (explored >= searchLimit) return false;
    for (const [i, { seat: placedSeat }] of ordered.entries()) {
      if (i >= index) break;
      const previous = best.has(placedSeat.id);
      if (decisions[i] !== previous) {
        if (!decisions[i] && previous) return false;
        break;
      }
    }

    const { seat, eligible, cap } = seatToPlace;
    for (const personId of eligible) {
      const newLoad = (loads.get(personId) ?? 0) + 1;
      const nextTightest = Math.min(cap, caps.get(personId) ?? cap);
      if (newLoad > nextTightest) continue;
      assignment.set(seat.id, personId);
      decisions[index] = true;
      const nextLoads = new Map(loads);
      const nextCaps = new Map(caps);
      nextLoads.set(personId, newLoad);
      nextCaps.set(personId, nextTightest);
      if (search(index + 1, nextLoads, nextCaps)) return true;
      assignment.delete(seat.id);
      decisions[index] = false;
      if (explored >= searchLimit) break;
    }
    if (explored < searchLimit) {
      decisions[index] = false;
      if (search(index + 1, loads, caps)) return true;
    }
    return false;
  };

  search(0, new Map(), new Map());
  for (const seatId of best.keys()) seated.add(seatId);
  for (const { seat, eligible } of ordered) {
    if (!seated.has(seat.id) && eligible.length > 0) overRatio.add(seat.id);
  }
  return { seated, overRatio };
}

/**
 * The marked seats of one departure within the room its instructors have, and
 * (with a `candidate`) whether one more seat of that course would fit without
 * unseating a seat already marked.
 */
export function trainingRoom(input: {
  marked: readonly TrainingRoomSeat[];
  candidate?: TrainingRoomSeat;
  sessionCrew: ReadonlyMap<string, readonly CrewMember[]>;
  departureCrew: readonly CrewMember[];
}): { seated: ReadonlySet<string>; overRatio: ReadonlySet<string>; spare: boolean } {
  const { marked, candidate, sessionCrew, departureCrew } = input;
  const { seated, overRatio } = seatTrainingRoom(marked, sessionCrew, departureCrew);
  if (!candidate) return { seated, overRatio, spare: false };
  const withCandidate = seatTrainingRoom([...marked, candidate], sessionCrew, departureCrew).seated;
  const spare =
    withCandidate.has(candidate.id) &&
    marked.every((seat) => withCandidate.has(seat.id) === seated.has(seat.id));
  return { seated, overRatio, spare };
}

/** A conditional depth prompt, not a claim about underwater groups or clearance. */
export function mixedTrainingDepthAdvisory(courses: readonly { intro?: boolean }[]): boolean {
  // Saved manifests from before course type was carried have unknown kinds.
  // Two distinct marked seats may still be mixed, so ask rather than imply clearance.
  return courses.some(
    (course, index) =>
      course.intro !== false &&
      courses.some((other, otherIndex) => otherIndex !== index && other.intro !== true),
  );
}

/** The ladder's order, as `certificationRank` (./readiness.ts) reads it; kept here so this module imports no gate. */
const RANK: Record<CertificationLevel, number> = {
  open_water: 1,
  advanced_open_water: 2,
  rescue: 3,
  divemaster: 4,
  instructor: 5,
};
const certificationRank = (level: CertificationLevel) => RANK[level];

/** What a course says about levels, for a marked training dive. */
export type TrainingDiveCourse = {
  /** `courses.minimum_certification_level`: what a student must hold to start it. */
  minimumLevel: CertificationLevel | null;
  /** `courses.certifies_level`: the card it trains toward; null for none. */
  certifiesLevel: CertificationLevel | null;
  /** `courses.is_intro_course`: a Discover Scuba taster. */
  intro: boolean;
};

/**
 * The level a training dive on this course answers to: lowered only as far as
 * the course reaches, never raised. An intro session or a course that certifies
 * no level keeps the departure's level.
 */
export function trainingDiveRequiredLevel(
  required: CertificationLevel | null,
  course: TrainingDiveCourse,
): CertificationLevel | null {
  if (!required || course.intro || !course.certifiesLevel) return required;
  if (certificationRank(required) > certificationRank(course.certifiesLevel)) return required;
  if (!course.minimumLevel) return null;
  return certificationRank(course.minimumLevel) < certificationRank(required)
    ? course.minimumLevel
    : required;
}

/**
 * The site requirement a marked training dive answers to: only a site's level
 * is lowered (or the trip's unchosen default, see `tripAndSiteSides`).
 * Readiness and trip admission both fold through this, so a mark lowers a
 * level in both gates or in neither.
 */
function trainingDiveSiteRequirement<
  T extends { minimumCertificationLevel: CertificationLevel | null },
>(site: T | null | undefined, course: TrainingDiveCourse | null | undefined): T | null {
  if (!site) return null;
  if (!course) return site;
  return {
    ...site,
    minimumCertificationLevel: trainingDiveRequiredLevel(site.minimumCertificationLevel, course),
  };
}

/**
 * Whether a marked training dive asks the diver for no card at all where the
 * departure asks for `required`: the lowering reached nothing, so the card
 * line must not say a card is "on file".
 */
export function trainingDiveAsksNoCard(
  required: Requirement,
  course: TrainingDiveCourse | null,
): boolean {
  // A nitrox or specialty card is still asked: only the level is ever lowered.
  if (required.requiresNitrox || required.requiredSpecialties.length > 0) return false;
  const level = required.minimumCertificationLevel;
  return level !== null && course !== null && trainingDiveRequiredLevel(level, course) === null;
}

/** The trip's own requirement as the gates read it; the default flag is required, or the sale would refuse a seat readiness clears. */
export type TripLevelRequirement = Requirement & {
  minimumCertificationIsDefault: boolean;
};

/**
 * A default level counts as the site's, not the trip's: `insertTripInstance`
 * writes Open Water as a default nobody chose, so where a site states a level
 * it moves to the site side, where a mark may lower it. Only the level moves;
 * the union is unchanged, so an unmarked seat is held to the default as before.
 */
function tripAndSiteSides<T extends TripLevelRequirement>(
  trip: T | null | undefined,
  site: Requirement | null | undefined,
): { trip: T | null; site: Requirement | null } {
  const level = trip?.minimumCertificationLevel ?? null;
  // Only where a site states a level of its own: with none, the default is the
  // only level anyone stated, and it stays the trip's.
  if (
    trip?.minimumCertificationIsDefault !== true ||
    level === null ||
    !site?.minimumCertificationLevel
  ) {
    return { trip: trip ?? null, site: site ?? null };
  }
  return {
    trip: { ...trip, minimumCertificationLevel: null },
    site: unionRequirements(site, {
      minimumCertificationLevel: level,
      requiredSpecialties: [],
      requiresNitrox: false,
    }),
  };
}

/** The no-card wording is valid only when the trip itself asks for no card. */
export function trainingDiveAsksNoCardForSite(
  trip: TripLevelRequirement | null | undefined,
  site: Requirement | null | undefined,
  course: TrainingDiveCourse | null,
  reach: TrainingDiveReach = "site",
): boolean {
  if (reach === "default" || !site?.minimumCertificationLevel) {
    // Only the default is lowered: no card is asked when it was the only
    // card asked and the course lowers it to nothing.
    return (
      trip?.minimumCertificationIsDefault === true &&
      requirementDemandsNothing(site) &&
      trainingDiveAsksNoCard(trip, course)
    );
  }
  const sides = tripAndSiteSides(trip, site);
  return (
    requirementDemandsNothing(sides.trip) &&
    !!sides.site &&
    trainingDiveAsksNoCard(sides.site, course)
  );
}

/**
 * Whether a marked seat's training dive can be tied to one site: only one planned
 * dive at one site. The sale (`markableTrainingDives`) asks this same function,
 * so admission cannot sell a seat readiness would refuse at the rail.
 */
export function trainingSiteAttributionKnown(
  plannedDives: number | null | undefined,
  siteCount: number,
): boolean {
  return plannedDives === 1 && siteCount === 1;
}

/**
 * How far a marked training dive's lowering reaches: `site` (one dive, one
 * site: the site's level, with a default folded in); `default` (two or more
 * dives with sites: only the unchosen trip-wide default); `null` (no site, or
 * two sites for one dive: nothing). Readiness and the sale both read this.
 */
export type TrainingDiveReach = "site" | "default";

export function trainingDiveReach(
  plannedDives: number | null | undefined,
  siteCount: number,
): TrainingDiveReach | null {
  if (siteCount === 0) return null;
  if (trainingSiteAttributionKnown(plannedDives, siteCount)) return "site";
  return plannedDives != null && plannedDives >= 2 ? "default" : null;
}

/** The trip's requirement with only a default level lowered for `course`. */
function defaultLowered<T extends TripLevelRequirement>(
  trip: T | null | undefined,
  course: TrainingDiveCourse,
): T | null {
  if (!trip) return null;
  if (trip.minimumCertificationIsDefault !== true) return trip;
  return {
    ...trip,
    minimumCertificationLevel: trainingDiveRequiredLevel(trip.minimumCertificationLevel, course),
  };
}

/**
 * The requirement a marked training dive boards on: trip and sites folded, the
 * course lowering the level only as far as `reach` allows. Both gates fold through this.
 */
export function markedTrainingRequirement(
  trip: TripLevelRequirement | null | undefined,
  site: Requirement | null | undefined,
  course: TrainingDiveCourse | null | undefined,
  reach: TrainingDiveReach,
): Requirement {
  // A site that states no level leaves only the default to lower, at one
  // dive as at several.
  if (course && (reach === "default" || !site?.minimumCertificationLevel)) {
    return unionRequirements(defaultLowered(trip, course), site);
  }
  const sides = tripAndSiteSides(trip, site);
  return unionRequirements(sides.trip, trainingDiveSiteRequirement(sides.site, course));
}

/**
 * The course a marked training dive answers to: with the mark standing, the course readable and its
 * instructor aboard for this seat; otherwise null, and the departure's level
 * stands. Only the level: a site's specialty or nitrox gate is unchanged.
 */
export function trainingDiveLevel(mark: TrainingMarkState | undefined): TrainingDiveCourse | null {
  if (!mark?.valid || !mark.courseInstructorAboard) return null;
  return mark.enrollmentCourse ?? null;
}
