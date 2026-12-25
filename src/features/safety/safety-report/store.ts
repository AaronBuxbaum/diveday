import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { oldestMarkFirst } from "@/db/boarding/roll-call-order";
import { markBookingId, markCrewPersonId } from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { listShopIncidentReports } from "@/db/safety/incident-report-reads";
import { crewMarks, seatMarks } from "@/db/schema";
import {
  activityEvents,
  bookings,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { shopMonthBounds } from "@/lib/time/zoned";
import { hasReturned } from "@/lib/trips/trips";
import {
  type SafetyCrewMember,
  type SafetyMonth,
  type SafetyMonthInput,
  type SafetyYear,
  summarizeSafetyMonth,
  summarizeSafetyYear,
} from "./rules";

type SafetyPeriod = { shopId: string; from: Date; to: Date; timeZone: string; now?: Date };

/**
 * **The Safety tab's month, read from existing records** (ADR
 * 20261012-incident-reports). No new tracking: roll call, the crew list, the
 * staff credentials and the activity trail are all read as they stand, and
 * `summarizeSafetyMonth` (src/features/safety/safety-report/rules.ts) does the counting.
 *
 * The departures are the ones that **left in the period and are home**
 * (`hasReturned`): a boat still out has a count that is not due yet, and
 * calling it open would be a figure that changes by the hour.
 *
 * Owner/manager reading. The page gates it; this reads only `shopId`'s rows.
 */
export async function getSafetyMonth(db: DbExecutor, period: SafetyPeriod): Promise<SafetyMonth> {
  return summarizeSafetyMonth((await readSafetyPeriod(db, period))(period.from, period.to));
}

async function departuresHome(
  db: DbExecutor,
  { shopId, from, to, now }: { shopId: string; from: Date; to: Date; now: Date },
) {
  return (
    await db
      .select({
        id: trips.id,
        title: trips.title,
        startsAt: trips.startsAt,
        endsAt: trips.endsAt,
        plannedDives: trips.plannedDives,
        diveMode: trips.diveMode,
      })
      .from(trips)
      .where(
        and(
          eq(trips.shopId, shopId),
          eq(trips.status, "scheduled"),
          gte(trips.startsAt, from),
          lt(trips.startsAt, to),
        ),
      )
      .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
  ).filter((trip) => hasReturned(trip.endsAt, now));
}

function departureRecords(db: DbExecutor, shopId: string, tripIds: string[]) {
  return queryAll(db, [
    () =>
      db
        .select({ tripId: bookings.tripId, bookingId: bookings.id })
        .from(bookings)
        .where(
          and(eq(bookings.shopId, shopId), inArray(bookings.tripId, tripIds), seatNotCancelled),
        ),
    () =>
      db
        .select({
          tripId: tripAssignments.tripId,
          personId: tripAssignments.personId,
          tripRole: tripAssignments.tripRole,
        })
        .from(tripAssignments)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, tripAssignments.personId),
        )
        .where(and(inArray(tripAssignments.tripId, tripIds), eq(peopleWithRemoved.shopId, shopId)))
        .orderBy(tripAssignments.tripId, tripAssignments.personId),
    () =>
      db
        .select({
          tripId: seatMarks.tripId,
          subjectId: markBookingId(seatMarks),
          checkpoint: seatMarks.checkpoint,
          status: seatMarks.status,
        })
        .from(seatMarks)
        // A seat cancelled after the boat left keeps its events; they must not
        // answer for a roster it is no longer on (as `listRollCallGaps` reads).
        .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
        .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, tripIds)))
        .orderBy(...oldestMarkFirst(seatMarks)),
    () =>
      db
        .select({
          tripId: crewMarks.tripId,
          subjectId: markCrewPersonId(crewMarks),
          checkpoint: crewMarks.checkpoint,
          status: crewMarks.status,
          credentialSnapshot: crewMarks.credentialSnapshot,
          credentialSnapshotStartedAt: crewMarks.credentialSnapshotStartedAt,
          credentialSnapshotCapturedAt: crewMarks.credentialSnapshotCapturedAt,
        })
        .from(crewMarks)
        .where(and(eq(crewMarks.shopId, shopId), inArray(crewMarks.tripId, tripIds)))
        .orderBy(...oldestMarkFirst(crewMarks)),
  ]);
}

async function crewNamesAndRoles(db: DbExecutor, shopId: string, crewIds: string[]) {
  return crewIds.length
    ? await queryAll(db, [
        () =>
          db
            .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
            .from(includingRemoved(peopleWithRemoved))
            .where(
              and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, crewIds)),
            ),
        // The standing roles, which name the job when the roster does not.
        () =>
          db
            .select({ personId: personRoles.personId, role: personRoles.role })
            .from(personRoles)
            .innerJoin(
              includingRemoved(peopleWithRemoved),
              eq(peopleWithRemoved.id, personRoles.personId),
            )
            .where(
              and(eq(peopleWithRemoved.shopId, shopId), inArray(personRoles.personId, crewIds)),
            ),
      ])
    : ([[], []] as const);
}

/** One set of reads for the whole period; the answer hands back the records of any span inside it. */
async function readSafetyPeriod(
  db: DbExecutor,
  { shopId, from, to, timeZone, now = nowDate() }: SafetyPeriod,
): Promise<(spanFrom: Date, spanTo: Date) => SafetyMonthInput> {
  const tripRows = await departuresHome(db, { shopId, from, to, now });
  // An occurrence nobody booked and nobody counted is passed over in
  // `summarizeSafetyMonth`, as Today passes it over.
  const tripIds = tripRows.map((trip) => trip.id);

  const overrides = await db
    .select({ occurredAt: activityEvents.occurredAt })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.shopId, shopId),
        eq(activityEvents.code, "participant_type_changed"),
        sql`${activityEvents.params}->>'certCheck' = 'overridden'`,
        gte(activityEvents.occurredAt, from),
        lt(activityEvents.occurredAt, to),
      ),
    );
  const overridesIn = (spanFrom: Date, spanTo: Date) =>
    overrides.filter(({ occurredAt }) => occurredAt >= spanFrom && occurredAt < spanTo).length;

  if (tripIds.length === 0) {
    return (spanFrom, spanTo) => ({
      timeZone,
      departures: [],
      diverEvents: [],
      crewEvents: [],
      credentials: [],
      personNames: new Map(),
      certOverrides: overridesIn(spanFrom, spanTo),
    });
  }

  const [roster, crew, diverEvents, crewEvents] = await departureRecords(db, shopId, tripIds);

  const crewIds = [...new Set(crew.map((row) => row.personId))];
  const [names, shopRoleRows] = await crewNamesAndRoles(db, shopId, crewIds);

  const bookingsByTrip = new Map<string, string[]>();
  for (const row of roster) {
    const list = bookingsByTrip.get(row.tripId) ?? [];
    list.push(row.bookingId);
    bookingsByTrip.set(row.tripId, list);
  }
  const shopRolesByPerson = new Map<string, string[]>();
  for (const row of shopRoleRows) {
    const list = shopRolesByPerson.get(row.personId) ?? [];
    list.push(row.role);
    shopRolesByPerson.set(row.personId, list);
  }
  const crewByTrip = new Map<string, SafetyCrewMember[]>();
  for (const row of crew) {
    const list = crewByTrip.get(row.tripId) ?? [];
    list.push({
      personId: row.personId,
      tripRole: row.tripRole,
      shopRoles: shopRolesByPerson.get(row.personId) ?? [],
    });
    crewByTrip.set(row.tripId, list);
  }

  const personNames = new Map(names.map((row) => [row.id, row.fullName]));
  return (spanFrom, spanTo) => {
    const departures = tripRows.filter(({ startsAt }) => startsAt >= spanFrom && startsAt < spanTo);
    const inSpan = new Set(departures.map((trip) => trip.id));
    return {
      timeZone,
      departures: departures.map((trip) => ({
        tripId: trip.id,
        title: trip.title,
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        plannedDives: trip.plannedDives,
        diveMode: trip.diveMode,
        bookingIds: bookingsByTrip.get(trip.id) ?? [],
        crew: crewByTrip.get(trip.id) ?? [],
      })),
      diverEvents: diverEvents.filter((event) => inSpan.has(event.tripId)),
      crewEvents: crewEvents.filter((event) => inSpan.has(event.tripId)),
      // Recorded transaction times do not prove commit before departure.
      credentials: [],
      unavailableCredentialPeople: new Set(crewIds),
      personNames,
      certOverrides: overridesIn(spanFrom, spanTo),
    };
  };
}

/**
 * **The Safety year**: each month
 * of `year` counted as its own month view counts it, folded by
 * `summarizeSafetyYear`, so the year is the sum of the twelve pages it
 * stands for. Months after `now` have nothing back and are not read. The
 * records are read once for the whole year.
 */
export async function getSafetyYear(
  db: DbExecutor,
  shopId: string,
  year: number,
  timeZone: string,
  now: Date = nowDate(),
): Promise<SafetyYear> {
  const months = Array.from({ length: 12 }, (_, index) =>
    shopMonthBounds({ year, month: index + 1 }, timeZone),
  ).filter(({ from }) => from < now);
  const [first, last] = [months[0], months.at(-1)];
  if (!first || !last) return summarizeSafetyYear([]);
  const recordsIn = await readSafetyPeriod(db, {
    shopId,
    from: first.from,
    to: last.to,
    timeZone,
    now,
  });
  return summarizeSafetyYear(
    months.map(({ from, to }) => summarizeSafetyMonth(recordsIn(from, to))),
  );
}

/**
 * The safety page's two other reads, kept beside its reader: the Reports gate
 * (`requireShopSurface`'s `allow`, re-read against the database) and the
 * earliest departure the page can step back to, which the page needs before
 * it knows which period it is showing.
 */
export { earliestReportedTripStart } from "@/features/reports/reporting";

/**
 * **The safety page's figures for one period**: a year is the sum
 * of its months, each read by its own rules (review F1); a month is read
 * directly. Then the period's incident reports as this reader may see them.
 */
export async function getSafetyPage(
  db: AppDb,
  shopId: string,
  personId: string,
  period: { year: number | null; from: Date; to: Date; timeZone: string; now: Date },
) {
  const { from, to, timeZone, now } = period;
  const yearMonths =
    period.year !== null ? await getSafetyYear(db, shopId, period.year, timeZone, now) : null;
  const safety: SafetyMonth =
    yearMonths ?? (await getSafetyMonth(db, { shopId, from, to, timeZone, now }));
  const incidents = await listShopIncidentReports(db, shopId, personId, from, to);
  return { yearMonths, safety, incidents };
}

export { listStaffCredentials } from "@/db/accounts/staff-credentials";
