import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
} from "drizzle-orm";
import { levelCardLevel } from "@/db/certifications/card-columns";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import {
  bookings,
  cards,
  courses,
  includingDeleted,
  people,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import {
  notRehearsal,
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips";
import {
  physicianReferrals,
  recentlyInvitedPeople,
} from "@/features/crew-and-boats/invite-suggestions";
import { listCatalogInProgressionOrder } from "@/features/training/courses";
import {
  type CertificationLevel,
  certificationRank,
} from "@/lib/certifications/certification-levels";
import { sellableSeats } from "@/lib/safety/boat-safety";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { courseLadderSince, ladderExclusion, nextCourseFor } from "./rules";

/** One person who finished a course here and has not booked its next step. */
type LadderPerson = {
  personId: string;
  fullName: string;
  /** Has an address, has not opted out, and was not invited inside the cooldown. */
  invitable: boolean;
  /**
   * Their release is parked on a physician's referral, uncleared (dive-domain
   * review N4): the desk calls rather than emails a course invite.
   */
  medicalReferral: boolean;
};

export type LadderStep = {
  course: { id: string; title: string };
  next: { id: string; title: string };
  /**
   * `taster`: did the taster in the window, `count` of them, `wentOn` booked
   * the next course. `certified`: carded here in the window, `count` of them,
   * `wentOn` booked the next course.
   */
  kind: "taster" | "certified";
  count: number;
  wentOn: number;
  /** Those who have not booked the next step, by name. */
  stalled: LadderPerson[];
  /** The next course's soonest public session with a seat, if there is one. */
  nextSession: { tripId: string; startsAt: Date; booked: number; capacity: number } | null;
};

/**
 * **The course ladder for the Courses page**: for
 * each course with a next step and anyone in the last twelve months, how many
 * finished it here and how many went on, the names of those who did not, and
 * the next session to ask them to.
 *
 * A taster's cohort is everyone with a seat on a sailed session of it; a
 * certification's is every live card the shop issued from one of its
 * sessions. "Went on" is any seat held on any session of the next course.
 * Erased and merged people are left out; rehearsals count for nothing.
 *
 * The names never include anyone the next course is wrong for
 * (`ladderExclusion`, dive-domain review F3): a card at or above the level it
 * certifies, from any agency and in any state, or younger than its minimum
 * age on the next session's day (today's, with no session).
 */
export async function getCourseLadder(
  db: DbExecutor,
  shopId: string,
  now: Date,
  timeZone: string,
): Promise<LadderStep[]> {
  const catalog = await listCatalogInProgressionOrder(db, shopId);
  const pairs = catalog.flatMap((course) => {
    const next = nextCourseFor(course, catalog);
    return next ? [{ course, next }] : [];
  });
  if (pairs.length === 0) return [];
  const since = courseLadderSince(now);
  const sailedBefore = new Date(now.getTime() - DEPARTURE_BUFFER_MS);

  const steps = await queryAll(
    db,
    pairs.map(({ course, next }) => async () => {
      const cohort = course.isIntroCourse
        ? await db
            .selectDistinct({ personId: people.id, fullName: people.fullName })
            .from(bookings)
            .innerJoin(trips, eq(trips.id, bookings.tripId))
            .innerJoin(people, eq(people.id, bookings.personId))
            .where(
              and(
                eq(bookings.shopId, shopId),
                eq(trips.shopId, shopId),
                eq(trips.courseId, course.id),
                gte(trips.startsAt, since),
                lt(trips.startsAt, sailedBefore),
                notRehearsal(trips),
                notInArray(bookings.status, ["cancelled", "no_show"]),
                isNull(people.mergedIntoPersonId),
              ),
            )
        : await db
            .selectDistinct({ personId: people.id, fullName: people.fullName })
            .from(cards)
            .innerJoin(
              includingDeleted(tripsWithDeleted),
              eq(tripsWithDeleted.id, cards.issuedFromTripId),
            )
            .innerJoin(people, eq(people.id, cards.personId))
            .where(
              and(
                eq(cards.shopId, shopId),
                eq(cards.kind, "level"),
                eq(tripsWithDeleted.shopId, shopId),
                eq(tripsWithDeleted.courseId, course.id),
                isNull(cards.deletedAt),
                isNotNull(cards.issuedByShopAt),
                gte(cards.issuedByShopAt, since),
                isNull(people.mergedIntoPersonId),
              ),
            );
      if (cohort.length === 0) return null;
      const ids = cohort.map((row) => row.personId);
      const wentOnRows = await db
        .selectDistinct({ personId: bookings.personId })
        .from(bookings)
        .innerJoin(trips, eq(trips.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            inArray(bookings.personId, ids),
            eq(trips.courseId, next.id),
            notRehearsal(trips),
            notInArray(bookings.status, ["cancelled", "no_show"]),
          ),
        );
      const wentOn = new Set(wentOnRows.map((row) => row.personId));
      return { course, next, cohort, wentOn };
    }),
  );
  const live = steps.filter((step) => step !== null);
  if (live.length === 0) return [];

  const stalledIds = [
    ...new Set(
      live.flatMap((step) =>
        step.cohort.filter((row) => !step.wentOn.has(row.personId)).map((row) => row.personId),
      ),
    ),
  ];
  const [reachable, recent, sessions, facts, referred] = await queryAll(db, [
    async () =>
      stalledIds.length
        ? db
            .select({ id: people.id })
            .from(people)
            .where(
              and(
                eq(people.shopId, shopId),
                inArray(people.id, stalledIds),
                isNotNull(people.email),
                isNull(people.courtesyEmailOptOutAt),
                isNull(people.anonymizedAt),
              ),
            )
        : [],
    () => recentlyInvitedPeople(db, shopId, now),
    () =>
      nextSessionsFor(
        db,
        shopId,
        live.map((step) => step.next.id),
        now,
      ),
    () => ladderFacts(db, shopId, stalledIds),
    () => physicianReferrals(db, shopId, stalledIds),
  ]);
  const canReach = new Set(reachable.map((row) => row.id));
  const today = calendarDateInTimezone(now, timeZone);

  return live.map(({ course, next, cohort, wentOn }) => {
    const nextSession = sessions.get(next.id) ?? null;
    const onDate = nextSession ? calendarDateInTimezone(nextSession.startsAt, timeZone) : today;
    return {
      course: { id: course.id, title: course.title },
      next: { id: next.id, title: next.title },
      kind: course.isIntroCourse ? ("taster" as const) : ("certified" as const),
      count: cohort.length,
      wentOn: wentOn.size,
      stalled: cohort
        .filter((row) => !wentOn.has(row.personId))
        .filter((row) => ladderExclusion(next, factsFor(facts, row.personId), onDate) === null)
        .sort((a, b) => a.fullName.localeCompare(b.fullName))
        .map((row) => ({
          personId: row.personId,
          fullName: row.fullName,
          invitable: canReach.has(row.personId) && !recent.has(row.personId),
          medicalReferral: referred.has(row.personId),
        })),
      nextSession,
    };
  });
}

type LadderFacts = Map<
  string,
  { heldLevels: CertificationLevel[]; dateOfBirth: CalendarDate | null }
>;

function factsFor(facts: LadderFacts, personId: string) {
  return facts.get(personId) ?? { heldLevels: [], dateOfBirth: null };
}

/** Every live level card (any agency, any state) and the date of birth of each person. */
async function ladderFacts(
  db: DbExecutor,
  shopId: string,
  personIds: string[],
): Promise<LadderFacts> {
  const facts: LadderFacts = new Map();
  if (personIds.length === 0) return facts;
  const [levelRows, births] = await queryAll(db, [
    () =>
      db
        .select({ personId: cards.personId, level: levelCardLevel })
        .from(cards)
        .where(
          and(
            eq(cards.shopId, shopId),
            eq(cards.kind, "level"),
            inArray(cards.personId, personIds),
            isNull(cards.deletedAt),
          ),
        ),
    () =>
      db
        .select({ id: people.id, dateOfBirth: people.dateOfBirth })
        .from(people)
        .where(and(eq(people.shopId, shopId), inArray(people.id, personIds))),
  ]);
  for (const row of births) facts.set(row.id, { heldLevels: [], dateOfBirth: row.dateOfBirth });
  for (const card of levelRows) {
    const entry = facts.get(card.personId) ?? { heldLevels: [], dateOfBirth: null };
    entry.heldLevels.push(card.level);
    facts.set(card.personId, entry);
  }
  return facts;
}

/**
 * The ladder's own refusal for one invite, re-run by the action for a page
 * left open (dive-domain review F3, security review N3): the trip must be a
 * live session of a course, and the person must not already hold that
 * course's card or be under its minimum age on the session's day. `null`
 * when they may be asked. The departure's own gate (public, scheduled, a
 * seat, the course prerequisite) is `departureOpenToDiver`, under the
 * cooldown lock.
 */
export async function ladderInviteRefusal(
  db: DbExecutor,
  input: { shopId: string; personId: string; tripId: string; timeZone: string },
): Promise<"not_a_course_session" | "holds_next" | "under_age" | null> {
  const [session] = await db
    .select({
      startsAt: trips.startsAt,
      certifiesLevel: courses.certifiesLevel,
      minimumAge: courses.minimumAge,
    })
    .from(trips)
    .innerJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, input.shopId)))
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (!session) return "not_a_course_session";
  const facts = await ladderFacts(db, input.shopId, [input.personId]);
  return ladderExclusion(
    session,
    factsFor(facts, input.personId),
    calendarDateInTimezone(session.startsAt, input.timeZone),
  );
}

/** Each course's soonest public, scheduled session that still has a seat. */
async function nextSessionsFor(
  db: DbExecutor,
  shopId: string,
  courseIds: string[],
  now: Date,
): Promise<Map<string, NonNullable<LadderStep["nextSession"]>>> {
  const rows = await db
    .select({
      tripId: tripsWithDeleted.id,
      courseId: tripsWithDeleted.courseId,
      startsAt: tripsWithDeleted.startsAt,
      capacity: tripsWithDeleted.capacity,
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
      booked: count(bookings.id),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          inArray(tripsWithDeleted.courseId, courseIds),
          notRehearsal(tripsWithDeleted),
          eq(tripsWithDeleted.status, "scheduled"),
          eq(tripsWithDeleted.isPrivate, false),
          gt(tripsWithDeleted.startsAt, now),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  const soonest = new Map<string, NonNullable<LadderStep["nextSession"]>>();
  for (const row of rows) {
    if (!row.courseId || soonest.has(row.courseId)) continue;
    const capacity = sellableSeats(
      row.capacity,
      row.certifiedPassengers,
      row.boatCapacity,
      row.assignedCrewCount,
    );
    if (row.booked >= capacity) continue;
    soonest.set(row.courseId, {
      tripId: row.tripId,
      startsAt: row.startsAt,
      booked: row.booked,
      capacity,
    });
  }
  return soonest;
}

/** The one course a diver could take next here, with its soonest open session. */
export type DiverNextCourse = {
  slug: string;
  title: string;
  /** Null when the shop has no public session of it with a seat yet. */
  nextSessionStartsAt: Date | null;
};

/**
 * **The next rung for one diver**: the course that follows the
 * highest level card this diver holds here (any agency, any state), or the
 * entry certification for a diver with none, read off the shop's catalog by
 * the same rule as the ladder (`nextCourseFor`). Null when the shop has no
 * such course, the diver already holds what it certifies or is under its
 * minimum age, or already has a seat on any session of it (the one just
 * sailed included, before its card is issued). The caller checks the shop's
 * Courses switch, which it has already read.
 *
 * One wave of three statements, then the chosen course's next session.
 */
export async function nextCourseForDiver(
  db: DbExecutor,
  input: { shopId: string; personId: string; now: Date; timeZone: string },
): Promise<DiverNextCourse | null> {
  const { shopId, personId, now, timeZone } = input;
  const [catalog, personRows, seatRows] = await queryAll(db, [
    () => listCatalogInProgressionOrder(db, shopId),
    () =>
      db
        .select({ dateOfBirth: people.dateOfBirth, level: cards.level })
        .from(people)
        .leftJoin(
          cards,
          and(
            eq(cards.personId, people.id),
            eq(cards.shopId, shopId),
            eq(cards.kind, "level"),
            isNull(cards.deletedAt),
          ),
        )
        .where(and(eq(people.id, personId), eq(people.shopId, shopId))),
    () =>
      db
        .selectDistinct({ courseId: trips.courseId })
        .from(bookings)
        .innerJoin(trips, eq(trips.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(bookings.personId, personId),
            isNotNull(trips.courseId),
            notInArray(bookings.status, ["cancelled", "no_show"]),
          ),
        ),
  ]);
  const heldLevels = personRows.flatMap((row) => (row.level ? [row.level] : []));
  const highest = heldLevels.reduce<CertificationLevel | null>(
    (best, level) =>
      best === null || certificationRank(level) > certificationRank(best) ? level : best,
    null,
  );
  const next = catalog.find(
    (course) =>
      course.isActive &&
      !course.isIntroCourse &&
      course.certifiesLevel !== null &&
      course.minimumCertificationLevel === highest,
  );
  if (!next || seatRows.some((row) => row.courseId === next.id)) return null;
  const session = (await nextSessionsFor(db, shopId, [next.id], now)).get(next.id) ?? null;
  const onDate = calendarDateInTimezone(session?.startsAt ?? now, timeZone);
  const person = { heldLevels, dateOfBirth: personRows[0]?.dateOfBirth ?? null };
  if (ladderExclusion(next, person, onDate) !== null) return null;
  return { slug: next.slug, title: next.title, nextSessionStartsAt: session?.startsAt ?? null };
}
