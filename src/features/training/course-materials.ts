import { aliasedTable, and, asc, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { inLongList, unshownOrder } from "@/db/platform/query-helpers";
import { bookings, peopleWithRemoved, trips } from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";

export type CourseMaterialsDoneOutcome =
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_a_course_session" | "changed" };

/**
 * How far apart two departures of one course may start and still be one
 * enrollment for the materials tick. A course run as a pool weekend and an
 * open-water weekend a month later is one student finishing one eLearning; the
 * same course taken again next season is not.
 */
export const COURSE_MATERIALS_WINDOW_DAYS = 120;
const WINDOW_MS = COURSE_MATERIALS_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Who marked a student's materials done, and when. */
export type CourseMaterialsDone = { at: Date; byPersonId: string; byName: string | null };

/**
 * **Whether each person has finished this course's materials**, read across
 * every live departure of the course that starts within
 * {@link COURSE_MATERIALS_WINDOW_DAYS} of `around` (ADR
 * 20261008-course-learning-materials). A course run as several departures is
 * one enrollment: ticked on the pool session, it is done on the open-water
 * one too. The earliest stamp wins, the same rule a repeat tick follows.
 *
 * The roster, the week-out reminder and `/ready` all read "done" here, so the
 * three can never disagree.
 */
export async function courseMaterialsDoneByPerson(
  db: AppDb,
  input: { shopId: string; courseId: string; personIds: readonly string[]; around: Date },
): Promise<Map<string, CourseMaterialsDone>> {
  const { shopId, courseId, personIds, around } = input;
  const seats = personIds.map((personId) => ({ courseId, personId, around }));
  const done = await courseMaterialsDoneBySeat(db, shopId, seats);
  return new Map(
    personIds.flatMap((personId, index) => {
      const mark = done[index];
      return mark ? [[personId, mark] as const] : [];
    }),
  );
}

export async function courseMaterialsDoneBySeat(
  db: AppDb,
  shopId: string,
  seats: readonly { courseId: string; personId: string; around: Date }[],
): Promise<(CourseMaterialsDone | null)[]> {
  if (seats.length === 0) return [];
  const marker = aliasedTable(peopleWithRemoved, "materials_marker");
  const rows = await db
    .select({
      courseId: trips.courseId,
      startsAt: trips.startsAt,
      personId: bookings.personId,
      at: bookings.courseMaterialsDoneAt,
      byPersonId: bookings.courseMaterialsDoneByPersonId,
      byName: marker.fullName,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .leftJoin(marker, eq(marker.id, bookings.courseMaterialsDoneByPersonId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(trips.shopId, shopId),
        inLongList(trips.courseId, [...new Set(seats.map((seat) => seat.courseId))]),
        inLongList(bookings.personId, [...new Set(seats.map((seat) => seat.personId))]),
        seatNotCancelled,
        isNotNull(bookings.courseMaterialsDoneAt),
      ),
    )
    .orderBy(...unshownOrder(asc(bookings.courseMaterialsDoneAt), asc(bookings.id)));
  const marksByPerson = Map.groupBy(rows, (row) => row.personId);
  return seats.map(({ courseId, personId, around }) => {
    const mark = marksByPerson
      .get(personId)
      ?.find(
        (row) =>
          row.courseId === courseId &&
          Math.abs(row.startsAt.getTime() - around.getTime()) <= WINDOW_MS,
      );
    return mark?.at && mark.byPersonId
      ? { at: mark.at, byPersonId: mark.byPersonId, byName: mark.byName }
      : null;
  });
}

/**
 * **A staffer ticks a student's learning materials done, or takes the tick
 * back** (ADR 20261008-course-learning-materials), from the course session's
 * own roster.
 *
 * Same boundary as `recordCourseNextStep`: a departure with no `course_id` is
 * `not_a_course_session`, so a fun dive never grows a homework column. The
 * stamp and its author move together (the `bookings_course_materials_done_
 * attributed` check refuses any other combination), and a second tick keeps
 * the first stamp rather than moving it — "done on Tuesday, by Ana" stays what
 * it was when a colleague taps it again from a stale tab. A tick already made
 * on another departure of the same course counts as that first stamp.
 *
 * Taking it back clears the person's stamp on every departure of the course
 * the read above would count, so "not done" is never contradicted by a tick
 * left on a sibling session.
 *
 * Tenant-scoped twice: the seat is read under `shopId`, and every write
 * matches on `shopId` too. Codes, never sentences.
 */
export async function recordCourseMaterialsDone(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    staffPersonId: string;
    done: boolean;
    /**
     * Takes the tick back only if it is still this staffer's, with this
     * stamp: the check rides in the UPDATE's WHERE, so a re-tick between a
     * caller's read and this write is never erased. Otherwise `changed`.
     */
    onlyIf?: { byPersonId: string; markedAt: Date };
    now?: Date;
  },
): Promise<CourseMaterialsDoneOutcome> {
  const [seat] = await db
    .select({
      id: bookings.id,
      personId: bookings.personId,
      courseId: trips.courseId,
      startsAt: trips.startsAt,
      doneAt: bookings.courseMaterialsDoneAt,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!seat) return { ok: false, reason: "not_found" };
  if (!seat.courseId) return { ok: false, reason: "not_a_course_session" };

  if (input.done) {
    if (seat.doneAt) return { ok: true };
    const already = await courseMaterialsDoneByPerson(db, {
      shopId: input.shopId,
      courseId: seat.courseId,
      personIds: [seat.personId],
      around: seat.startsAt,
    });
    if (already.has(seat.personId)) return { ok: true };
    await db
      .update(bookings)
      .set({
        courseMaterialsDoneAt: input.now ?? nowDate(),
        courseMaterialsDoneByPersonId: input.staffPersonId,
      })
      .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
    return { ok: true };
  }

  const siblings = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(trips.shopId, input.shopId),
        eq(trips.courseId, seat.courseId),
        eq(bookings.personId, seat.personId),
        gte(trips.startsAt, new Date(seat.startsAt.getTime() - WINDOW_MS)),
        lte(trips.startsAt, new Date(seat.startsAt.getTime() + WINDOW_MS)),
      ),
    );
  const cleared = { courseMaterialsDoneAt: null, courseMaterialsDoneByPersonId: null };
  const { onlyIf } = input;
  if (onlyIf) {
    const taken = await db
      .update(bookings)
      .set(cleared)
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          eq(bookings.courseMaterialsDoneByPersonId, onlyIf.byPersonId),
          eq(bookings.courseMaterialsDoneAt, onlyIf.markedAt),
        ),
      )
      .returning({ id: bookings.id });
    if (taken.length === 0) return { ok: false, reason: "changed" };
  }
  await db
    .update(bookings)
    .set(cleared)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        inArray(bookings.id, [input.bookingId, ...siblings.map((row) => row.id)]),
      ),
    );
  return { ok: true };
}
