import {
  and,
  countDistinct,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  type SQL,
  sum,
} from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { tipNetCents } from "@/db/money/tip-amounts";
import { queryAll } from "@/db/platform/query-helpers";
import { personRoles, tipCheckouts } from "@/db/schema";
import {
  bookings,
  cards,
  includingRemoved,
  peopleWithRemoved,
  tripAssignments,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema/index";
import { notRehearsal, seatHeld } from "@/db/trips/trips";
import { inWaterCrewRole } from "@/lib/crew-and-boats/crew-roles";
import type { MonthRef } from "@/lib/time/calendar";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { shopMonthBounds } from "@/lib/time/zoned";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import type { CrewSheetAssignment, CrewSheetCertified, CrewSheetTripTips } from "./rules";

export type CrewSheetInput = {
  assignments: CrewSheetAssignment[];
  tips: CrewSheetTripTips[];
  certified: CrewSheetCertified[];
};

/**
 * Everything the crew sheet needs for one shop-local month.
 *
 * **Which departures count.** Those that started inside the month and have sailed by `now`, are
 * live and were not called off: a booked-out boat next week, a cancelled charter and a practice
 * run are not shifts anyone worked.
 *
 * **How long one ran.** The trip's scheduled days so far when it has them, so a three-day course is
 * three working days rather than seventy-two hours; the departure's own window otherwise.
 *
 * **Who taught.** The person rostered as instructor on a course departure, or an instructor given
 * no job there (`inWaterCrewRole`); a student is a held diver seat, so a no-show was not taught.
 * Certified counts whoever tapped Certify, in the month of the tap, as Reports' year view does.
 *
 * **Which tips.** Paid ones only, in the departure's month, as `getMonthlyReport` anchors them.
 */
export async function crewSheetForMonth(
  db: DbExecutor,
  shopId: string,
  timeZone: string,
  month: MonthRef,
  now: Date,
): Promise<CrewSheetInput> {
  const { from, to } = shopMonthBounds(month, timeZone);
  const sailedBy = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  const worked = and(
    eq(tripsWithDeleted.shopId, shopId),
    eq(tripsWithDeleted.status, "scheduled"),
    gte(tripsWithDeleted.startsAt, from),
    lt(tripsWithDeleted.startsAt, to),
    lte(tripsWithDeleted.startsAt, sailedBy),
    notRehearsal(tripsWithDeleted),
  );

  const [rows, tips, certified] = await queryAll(db, [
    () => assignmentsOn(db, shopId, worked),
    // Every departure's tips, not only the crewed ones: the unassigned row keeps the rest visible.
    () => tipsOn(db, shopId, worked),
    () => certifiedBetween(db, shopId, from, to),
  ]);
  const tripIds = [...new Set(rows.map((row) => row.tripId))];
  const personIds = [...new Set(rows.map((row) => row.personId))];
  const [scheduleDays, students, roles] = tripIds.length
    ? await queryAll(db, [
        () => scheduleDaysOn(db, tripIds, sailedBy),
        () => studentsOn(db, shopId, tripIds),
        () => db.select().from(personRoles).where(inArray(personRoles.personId, personIds)),
      ])
    : [[], [], []];
  const daysByTrip = Map.groupBy(scheduleDays, (day) => day.tripId);
  const studentsByTrip = Map.groupBy(students, (student) => student.tripId);
  const rolesByPerson = Map.groupBy(roles, (role) => role.personId);

  return {
    assignments: rows.map((row) => {
      const windows = daysByTrip.get(row.tripId) ?? [row];
      const shopRoles = (rolesByPerson.get(row.personId) ?? []).map(({ role }) => role);
      const teaches =
        row.courseId !== null &&
        (row.tripRole === "instructor" ||
          inWaterCrewRole({ tripRole: row.tripRole, shopRoles }) === "instructor");
      return {
        tripId: row.tripId,
        personId: row.personId,
        personName: row.personName,
        tripRole: row.tripRole,
        minutes: windows.reduce((total, window) => total + minutesOf(window), 0),
        days: windows.map((window) => calendarDateInTimezone(window.startsAt, timeZone)),
        taught: teaches
          ? (studentsByTrip.get(row.tripId) ?? []).map(
              (student) => `${row.courseId}:${student.personId}`,
            )
          : [],
      };
    }),
    tips: tips.map((row) => ({ tripId: row.tripId, amountCents: Number(row.total ?? 0) })),
    certified,
  };
}

const minutesOf = (window: { startsAt: Date; endsAt: Date }) =>
  (window.endsAt.getTime() - window.startsAt.getTime()) / 60_000;

function assignmentsOn(db: DbExecutor, shopId: string, worked: SQL | undefined) {
  return (
    db
      .select({
        tripId: tripsWithDeleted.id,
        courseId: tripsWithDeleted.courseId,
        personId: peopleWithRemoved.id,
        personName: peopleWithRemoved.fullName,
        tripRole: tripAssignments.tripRole,
        startsAt: tripsWithDeleted.startsAt,
        endsAt: tripsWithDeleted.endsAt,
      })
      .from(tripAssignments)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
      // The person is re-scoped to the shop rather than trusted to belong to it because the trip does.
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        and(
          eq(peopleWithRemoved.id, tripAssignments.personId),
          eq(peopleWithRemoved.shopId, shopId),
        ),
      )
      .where(and(isNull(tripsWithDeleted.deletedAt), worked))
  );
}

function tipsOn(db: DbExecutor, shopId: string, worked: SQL | undefined) {
  return db
    .select({ tripId: tripsWithDeleted.id, total: sum(tipNetCents) })
    .from(tipCheckouts)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tipCheckouts.tripId))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        worked,
        eq(tipCheckouts.shopId, shopId),
        eq(tipCheckouts.status, "completed"),
      ),
    )
    .groupBy(tripsWithDeleted.id);
}

function scheduleDaysOn(db: DbExecutor, tripIds: string[], startedBy: Date) {
  return db
    .select({
      tripId: tripScheduleDays.tripId,
      startsAt: tripScheduleDays.startsAt,
      endsAt: tripScheduleDays.endsAt,
    })
    .from(tripScheduleDays)
    .where(
      and(inArray(tripScheduleDays.tripId, tripIds), lte(tripScheduleDays.startsAt, startedBy)),
    );
}

function studentsOn(db: DbExecutor, shopId: string, tripIds: string[]) {
  return db
    .select({ tripId: bookings.tripId, personId: bookings.personId })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.tripId, tripIds),
        seatHeld,
        eq(bookings.participantType, "diver"),
      ),
    );
}

function certifiedBetween(db: DbExecutor, shopId: string, from: Date, to: Date) {
  return db
    .select({
      personId: peopleWithRemoved.id,
      personName: peopleWithRemoved.fullName,
      students: countDistinct(cards.personId),
    })
    .from(cards)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, cards.issuedByPersonId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(cards.shopId, shopId),
        isNotNull(cards.issuedByShopAt),
        isNull(cards.deletedAt),
        gte(cards.issuedByShopAt, from),
        lt(cards.issuedByShopAt, to),
      ),
    )
    .groupBy(peopleWithRemoved.id, peopleWithRemoved.fullName);
}
