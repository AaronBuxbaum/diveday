import { and, eq, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { bookings, includingDeleted, tripsWithDeleted } from "@/db/schema";
import { readTrainingEnrollments } from "@/db/training/training-mark-resolve";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { seatStandsAhead } from "@/lib/people/guardian";
import { trainingMarkProblem } from "@/lib/training/training-mark";
import { hasReturned } from "@/lib/trips/trips";

/** Candidate facts carried with a roster; the domain rules below still decide standing. */
export type MinorDeclaredSeat = {
  bookingId: string;
  personId: string;
  status: string;
  participantType: ParticipantType;
  minorDeclaredAt: Date | null;
  trainingEnrollmentBookingId: string | null;
  trip: {
    deletedAt: Date | null;
    status: string;
    endsAt: Date;
    courseId: string | null;
    startsAt: Date;
  };
};

/** Read the same candidate seats inside the roster query, without another round trip. */
export function minorDeclaredSeatFacts(shopId: string, personId: SQL) {
  const seat = alias(bookings, "guardian_seat");
  const trip = alias(includingDeleted(tripsWithDeleted), "guardian_trip");
  return sql<MinorDeclaredSeat[]>`(
    select coalesce(jsonb_agg(jsonb_build_object(
      'bookingId', ${seat.id}, 'personId', ${seat.personId},
      'status', ${seat.status}, 'participantType', ${seat.participantType},
      'minorDeclaredAt', ${seat.minorDeclaredAt},
      'trainingEnrollmentBookingId', ${seat.trainingEnrollmentBookingId},
      'trip', jsonb_build_object(
        'deletedAt', ${trip.deletedAt}, 'status', ${trip.status},
        'endsAt', ${trip.endsAt}, 'courseId', ${trip.courseId}, 'startsAt', ${trip.startsAt}
      )
    )), '[]'::jsonb)
    from ${bookings} as "guardian_seat" inner join ${includingDeleted(tripsWithDeleted)} as "guardian_trip"
      on ${trip.id} = ${seat.tripId} and ${trip.shopId} = ${shopId}
    where ${seat.shopId} = ${shopId} and ${seat.personId} = ${personId}
      and (${seat.minorDeclaredAt} is not null or ${seat.trainingEnrollmentBookingId} is not null)
  )`.mapWith((rows: MinorDeclaredSeat[]) =>
    rows.map((row) => ({
      ...row,
      minorDeclaredAt: row.minorDeclaredAt === null ? null : new Date(row.minorDeclaredAt),
      trip: {
        ...row.trip,
        deletedAt: row.trip.deletedAt === null ? null : new Date(row.trip.deletedAt),
        endsAt: new Date(row.trip.endsAt),
        startsAt: new Date(row.trip.startsAt),
      },
    })),
  );
}

/**
 * **The seats among these whose training mark stands on an enrollment the booker declared
 * "Under 18"**, by seat booking id. The same rule readiness reads in
 * `minorDeclaredOf`: the mark is checked by `trainingMarkProblem`, the enrollment's stamp by
 * `readTrainingEnrollments`, so signing never asks less than boarding does.
 */
export async function enrollmentMinorDeclaredSeats(
  db: DbExecutor,
  shopId: string,
  seats: readonly {
    bookingId: string;
    personId: string;
    participantType: ParticipantType;
    trainingEnrollmentBookingId: string | null;
    tripCourseId: string | null;
    tripStartsAt: Date;
  }[],
): Promise<Set<string>> {
  const marked = seats.flatMap((seat) =>
    seat.trainingEnrollmentBookingId === null
      ? []
      : [{ ...seat, enrollmentBookingId: seat.trainingEnrollmentBookingId }],
  );
  const declared = new Set<string>();
  if (marked.length === 0) return declared;
  const enrollments = await readTrainingEnrollments(
    db,
    shopId,
    marked.map((seat) => seat.enrollmentBookingId),
  );
  for (const seat of marked) {
    const enrollment = enrollments.get(seat.enrollmentBookingId) ?? null;
    const problem = trainingMarkProblem(
      {
        personId: seat.personId,
        participantType: seat.participantType,
        onCourseSession: seat.tripCourseId !== null,
        departureStartsAt: seat.tripStartsAt,
      },
      enrollment,
    );
    if (problem === null && enrollment?.minorDeclared) declared.add(seat.bookingId);
  }
  return declared;
}

/**
 * **The people a booker marked "Under 18" on a seat still ahead** (Option A), for the person-scoped
 * readers with no seat in hand: a
 * counter rental's waiver standing and the diver record's paper release. The
 * rule over the rows is `minorDeclaredOnLiveUpcomingSeat`; the diver record
 * applies it to the seats it already holds. A called-off day's carried
 * preparation reads its own day's stamp too (`calledOffToo`).
 *
 * A seat whose training mark stands on an enrollment declared Under 18 speaks
 * for its person too (`enrollmentMinorDeclaredSeats`), as readiness reads it.
 *
 * Only stamped or marked seats are read, so the query is as small as the stamp is rare.
 * Nothing here writes a date of birth.
 */
export async function peopleMinorDeclared(
  db: DbExecutor,
  input: {
    shopId: string;
    personIds: readonly string[];
    now: Date;
    /**
     * Also a seat whose departure was called off, or the seat itself
     * cancelled, while that day is not yet over: the stranded card on `/ready`
     * is about that very day, so its booker's word still speaks for it.
     */
    calledOffToo?: boolean;
    /** Candidate rows already fetched by the roster, scoped to this shop. */
    seats?: readonly MinorDeclaredSeat[];
  },
): Promise<Set<string>> {
  const declared = new Set<string>();
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0) return declared;
  const seats =
    input.seats ??
    (await db
      .select({
        bookingId: bookings.id,
        personId: bookings.personId,
        status: bookings.status,
        participantType: bookings.participantType,
        minorDeclaredAt: bookings.minorDeclaredAt,
        trainingEnrollmentBookingId: bookings.trainingEnrollmentBookingId,
        trip: {
          deletedAt: tripsWithDeleted.deletedAt,
          status: tripsWithDeleted.status,
          endsAt: tripsWithDeleted.endsAt,
          courseId: tripsWithDeleted.courseId,
          startsAt: tripsWithDeleted.startsAt,
        },
      })
      .from(bookings)
      .innerJoin(
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, input.shopId)),
      )
      .where(
        and(
          eq(bookings.shopId, input.shopId),
          inArray(bookings.personId, personIds),
          or(isNotNull(bookings.minorDeclaredAt), isNotNull(bookings.trainingEnrollmentBookingId)),
        ),
      ));
  const standing = seats.filter(
    (seat) =>
      personIds.includes(seat.personId) &&
      (input.calledOffToo
        ? seat.trip.deletedAt === null && !hasReturned(seat.trip.endsAt, input.now)
        : seatStandsAhead(seat, input.now)),
  );
  const viaEnrollment = await enrollmentMinorDeclaredSeats(
    db,
    input.shopId,
    standing
      .filter((seat) => seat.minorDeclaredAt === null)
      .map((seat) => ({
        ...seat,
        tripCourseId: seat.trip.courseId,
        tripStartsAt: seat.trip.startsAt,
      })),
  );
  for (const seat of standing) {
    if (seat.minorDeclaredAt !== null || viaEnrollment.has(seat.bookingId)) {
      declared.add(seat.personId);
    }
  }
  return declared;
}
