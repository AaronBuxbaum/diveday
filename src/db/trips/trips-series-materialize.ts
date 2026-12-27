import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { queryAll } from "@/db/platform/query-helpers";
import { countWhere } from "@/db/platform/sql-values";
import {
  boats,
  bookingPayments,
  bookings,
  courses,
  includingDeleted,
  people,
  shops,
  tripDives,
  tripRequirements,
  tripScheduleDays,
  tripSeries,
  tripSeriesCrew,
  tripSeriesSkips,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";
import { seatsWithinCertificate } from "@/lib/safety/boat-safety";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDaysBetween,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { calendarDateParts } from "@/lib/time/calendar-date-parts";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime, type WallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { SERIES_HORIZON_DAYS, seriesOccurrenceDates } from "@/lib/trips/recurrence";
import {
  boatServiceWindow,
  firstHeldDayInWindow,
  HULL_NOT_IN_SHOP,
  hullHeldSpans,
  type ServiceWindow,
} from "@/lib/trips/service-window";
import {
  type CopiedRequirement,
  copiedRequirementColumns,
  insertTripInstances,
  resolveCourse,
  type TripInstanceParams,
  type TripScheduleDayInput,
} from "./trips-create";
import { seatStandingCrew } from "./trips-crew-standing";
import { seatNotCancelled } from "./trips-queries";

/** Recurring series (ADR 20260719-recurring-trip-series, 20260810-open-ended-recurring-trips); `docs/engineering/code-notes/db-trips-trips-series.md`. */

/** Where a materialization pass reads its per-occurrence shape from. */
type InstanceTemplate = {
  trip: typeof tripsWithDeleted.$inferSelect;
  requirement: CopiedRequirement | null;
  days: Array<{ startsAt: Date; endsAt: Date }>;
  drafts: Array<{
    diveNumber: number;
    title: string | null;
    diveSiteId: string | null;
    description: string | null;
    travelMinutes: number | null;
  }>;
};

/** The wall-clock time of day of an instant, placed on a different calendar date. */
function timeOfDayOnDate(instant: Date, date: CalendarDate, timeZone: string): WallTime {
  const wall = utcToWallTime(instant, timeZone);
  return { ...calendarDateParts(date), hour: wall.hour, minute: wall.minute };
}

/**
 * The template's meeting days re-placed on a new date: offsets from its actual first day, rebuilt from
 * wall-clock parts so a daylight-saving change keeps the published hour.
 */
export function daysOnOccurrence(
  templateDays: ReadonlyArray<{ startsAt: Date; endsAt: Date }>,
  occurrenceDate: CalendarDate,
  timeZone: string,
): TripScheduleDayInput[] {
  const firstDay = templateDays[0];
  if (!firstDay) return [];
  const dayOneDate = calendarDateInTimezone(firstDay.startsAt, timeZone);
  return templateDays.map((day, index) => {
    const startOffset = calendarDaysBetween(
      dayOneDate,
      calendarDateInTimezone(day.startsAt, timeZone),
    );
    const endOffset = calendarDaysBetween(dayOneDate, calendarDateInTimezone(day.endsAt, timeZone));
    return {
      dayNumber: index + 1,
      startsAt: wallTimeToUtc(
        timeOfDayOnDate(day.startsAt, shiftCalendarDate(occurrenceDate, startOffset), timeZone),
        timeZone,
      ),
      endsAt: wallTimeToUtc(
        timeOfDayOnDate(day.endsAt, shiftCalendarDate(occurrenceDate, endOffset), timeZone),
        timeZone,
      ),
    };
  });
}

/** The furthest-out instance of a series, with the shape a new date copies from. */
async function loadTemplate(
  tx: DbExecutor,
  shopId: string,
  seriesId: string,
  options: { lock?: boolean } = {},
): Promise<InstanceTemplate | null> {
  // The template's requirement row rides on the same read: a
  // second statement would cost the batched roll one more round trip.
  const furthest = tx
    .select({ trip: tripsWithDeleted, requirement: copiedRequirementColumns })
    .from(tripsWithDeleted)
    .leftJoin(
      tripRequirements,
      and(
        eq(tripRequirements.tripId, tripsWithDeleted.id),
        eq(tripRequirements.shopId, tripsWithDeleted.shopId),
      ),
    )
    .where(
      and(
        eq(tripsWithDeleted.seriesId, seriesId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .orderBy(desc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(1);
  const [row] = options.lock
    ? await furthest.for("share", { of: tripsWithDeleted })
    : await furthest;
  if (!row) return null;
  const { trip } = row;
  const { requirement } = row;
  const days = await tx
    .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, trip.id))
    .orderBy(asc(tripScheduleDays.dayNumber));
  const dives = await tx
    .select()
    .from(tripDives)
    .where(eq(tripDives.tripId, trip.id))
    .orderBy(asc(tripDives.diveNumber));
  return {
    trip,
    requirement,
    days: days.length > 0 ? days : [{ startsAt: trip.startsAt, endsAt: trip.endsAt }],
    drafts: dives.map((dive) => ({
      diveNumber: dive.diveNumber,
      title: dive.title,
      diveSiteId: dive.diveSiteId,
      description: dive.description,
      // Every Saturday runs the same route, so every instance inherits the same
      // legs (ADR 20260815-per-leg-travel-minutes).
      travelMinutes: dive.travelMinutes,
    })),
  };
}

async function holdBoat(
  tx: AppTransaction,
  shopId: string,
  boatId: string | null,
): Promise<{ yard: ServiceWindow | null; certifiedPassengers: number | null }> {
  if (!boatId) return { yard: null, certifiedPassengers: null };
  const [boat] = await tx
    .select({
      outOfServiceFrom: boats.outOfServiceFrom,
      outOfServiceUntil: boats.outOfServiceUntil,
      outOfServiceReason: boats.outOfServiceReason,
      certifiedPassengers: boats.certifiedPassengers,
    })
    .from(boats)
    .where(and(eq(boats.id, boatId), eq(boats.shopId, shopId)))
    .limit(1)
    .for("share");
  return boat
    ? { yard: boatServiceWindow(boat), certifiedPassengers: boat.certifiedPassengers }
    : { yard: HULL_NOT_IN_SHOP, certifiedPassengers: null };
}

/** Cadence dates already spoken for between `from` and `through`: ever materialized, or skipped. Bounded to the asked range. */
async function spokenForDates(
  tx: DbExecutor,
  series: Pick<typeof tripSeries.$inferSelect, "id" | "shopId">,
  range: { from: CalendarDate; through: CalendarDate },
): Promise<Set<string>> {
  // `queryAll`, not `Promise.all`: the nightly roll materializes inside a
  // transaction, which is one pinned client. See `queryAll` in `src/db/platform/query-helpers.ts`.
  const [taken, skipped] = await queryAll(tx, [
    () =>
      tx
        .select({ date: tripsWithDeleted.seriesOccurrenceDate })
        .from(includingDeleted(tripsWithDeleted))
        .where(
          and(
            eq(tripsWithDeleted.seriesId, series.id),
            eq(tripsWithDeleted.shopId, series.shopId),
            gte(tripsWithDeleted.seriesOccurrenceDate, range.from),
            lte(tripsWithDeleted.seriesOccurrenceDate, range.through),
          ),
        ),
    () =>
      tx
        .select({ date: tripSeriesSkips.occurrenceDate })
        .from(tripSeriesSkips)
        // Shop-scoped as well as series-scoped: the query carries the tenant condition.
        .where(
          and(
            eq(tripSeriesSkips.seriesId, series.id),
            eq(tripSeriesSkips.shopId, series.shopId),
            gte(tripSeriesSkips.occurrenceDate, range.from),
            lte(tripSeriesSkips.occurrenceDate, range.through),
          ),
        ),
  ]);
  const spokenFor = new Set<string>();
  for (const row of taken) if (row.date) spokenFor.add(row.date);
  for (const row of skipped) spokenFor.add(row.date);
  return spokenFor;
}

/** Whether a hull's window touches any shop-local day this occurrence holds the hull. */
function occurrenceMeetsYard(
  yard: ServiceWindow | null,
  days: readonly { startsAt: Date; endsAt: Date }[],
  timeZone: string,
): boolean {
  return firstHeldDayInWindow(yard, hullHeldSpans(days, timeZone)) !== null;
}

/** The trip page's yard line: the template's hull, its yard window's last day, dates the roll leaves off, and weeks that sail into it. */
export type SeriesYardLine = {
  boat: string;
  from: CalendarDate;
  until: CalendarDate;
  leftOff: CalendarDate[];
  onBoard: CalendarDate[];
};

/**
 * The yard line read from the board as it stands; nothing is stored. Bounded to the roll's horizon. Null with no
 * template, no boat (or another shop's), no window, or nothing in it.
 */
async function seriesYardLine(
  db: DbExecutor,
  series: typeof tripSeries.$inferSelect,
  timeZone: string,
  now: Date,
): Promise<SeriesYardLine | null> {
  const template = await loadTemplate(db, series.shopId, series.id);
  const boatId = template?.trip.boatId;
  if (!template || !boatId) return null;
  const [course] = template.trip.courseId
    ? await db
        .select({ isActive: courses.isActive })
        .from(courses)
        .where(and(eq(courses.id, template.trip.courseId), eq(courses.shopId, series.shopId)))
        .limit(1)
    : [{ isActive: true }];
  const rolls = course?.isActive === true;
  // Another shop's hull is no yard week to name: the roll puts nothing on it,
  // and the boat's papers here hold no window to explain it.
  const [boat] = await db
    .select({
      name: boats.name,
      outOfServiceFrom: boats.outOfServiceFrom,
      outOfServiceUntil: boats.outOfServiceUntil,
      outOfServiceReason: boats.outOfServiceReason,
    })
    .from(boats)
    .where(and(eq(boats.id, boatId), eq(boats.shopId, series.shopId)))
    .limit(1);
  const yard = boatServiceWindow(boat);
  if (!boat || !yard) return null;
  const range = {
    from: calendarDateInTimezone(now, timeZone),
    through: shiftCalendarDate(calendarDateInTimezone(now, timeZone), SERIES_HORIZON_DAYS),
  };
  const proposed =
    seriesOccurrenceDates({
      anchorDate: series.anchorDate,
      pattern: { intervalWeeks: series.intervalWeeks, weekdays: series.weekdayMask },
      ...range,
      endsOn: series.endsOn,
    }) ?? [];
  const spokenFor = await spokenForDates(db, series, range);
  const leftOff = proposed.filter(
    (occurrenceDate) =>
      rolls &&
      !spokenFor.has(occurrenceDate) &&
      occurrenceMeetsYard(
        yard,
        daysOnOccurrence(template.days, occurrenceDate, timeZone),
        timeZone,
      ),
  );
  const onBoard = await weeksOnBoardInYard(db, series, boatId, yard, range, timeZone, now);
  if (leftOff.length === 0 && onBoard.length === 0) return null;
  return { boat: boat.name, from: yard.from, until: yard.until, leftOff, onBoard };
}

/** The run's departures inside the horizon that hold the hull on a day of its window, by shop-local day. */
async function weeksOnBoardInYard(
  db: DbExecutor,
  series: Pick<typeof tripSeries.$inferSelect, "id" | "shopId">,
  boatId: string,
  yard: ServiceWindow,
  range: { from: CalendarDate; through: CalendarDate },
  timeZone: string,
  now: Date,
): Promise<CalendarDate[]> {
  const instances = await db
    .select({ id: trips.id, startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(trips)
    .where(
      and(
        eq(trips.seriesId, series.id),
        eq(trips.shopId, series.shopId),
        eq(trips.status, "scheduled"),
        eq(trips.diveMode, "boat"),
        eq(trips.boatId, boatId),
        gt(trips.endsAt, now),
        gte(trips.seriesOccurrenceDate, range.from),
        lte(trips.seriesOccurrenceDate, range.through),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  if (instances.length === 0) return [];
  const days = await db
    .select({
      tripId: tripScheduleDays.tripId,
      startsAt: tripScheduleDays.startsAt,
      endsAt: tripScheduleDays.endsAt,
    })
    .from(tripScheduleDays)
    .where(
      inArray(
        tripScheduleDays.tripId,
        instances.map((instance) => instance.id),
      ),
    );
  return instances
    .filter((instance) => {
      const legs = days.filter((day) => day.tripId === instance.id);
      return occurrenceMeetsYard(yard, legs.length > 0 ? legs : [instance], timeZone);
    })
    .map((instance) => calendarDateInTimezone(instance.startsAt, timeZone));
}

/**
 * Create an instance for every cadence date in the window not already spoken for (materialized or skipped);
 * idempotent, since creation, the trip page and the nightly cron all run it. Templates from the furthest-out
 * instance. Null with no template or an archived course: never guess the cert gate.
 */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function materializeWindow(
  tx: AppTransaction,
  input: {
    series: typeof tripSeries.$inferSelect;
    timeZone: string;
    from: CalendarDate;
    through: CalendarDate;
  },
): Promise<MaterializedWindow | null> {
  const { series, timeZone } = input;
  const proposed = seriesOccurrenceDates({
    anchorDate: series.anchorDate,
    pattern: { intervalWeeks: series.intervalWeeks, weekdays: series.weekdayMask },
    from: input.from,
    through: input.through,
    endsOn: series.endsOn,
  });
  if (!proposed) return null;
  if (proposed.length === 0) return { created: [], inTheYard: [] };

  // The run's own standing crew, never the furthest-out date's: a date the
  // roll had to leave short must not become every later date's crew.
  const standingCrew = await getSeriesStandingCrew(tx, series.shopId, series.id);
  if (standingCrew.length > 0) await lockCrewSchedule(tx, series.shopId, "crew");
  const template = await loadTemplate(tx, series.shopId, series.id, { lock: true });
  if (!template) return null;
  const { ok, course } = await resolveCourse(
    tx,
    series.shopId,
    template.trip.courseId ?? undefined,
  );
  if (!ok) return null;
  // A hull in the yard sails nothing: weeks touching the window are left off, not skipped, and returned.
  const inTheYard: CalendarDate[] = [];
  const boat = await holdBoat(tx, series.shopId, template.trip.boatId);
  // Every rolled departure starts inside the certificate (H-20261009-certificate-caps-seats): the template may predate it.
  const seats = seatsWithinCertificate(
    { capacity: template.trip.capacity, diverCapacity: template.trip.diverCapacity },
    boat.certifiedPassengers,
  );

  const spokenFor = await spokenForDates(tx, series, input);
  // One batch insert: a daily run over the horizon is 121 departures.
  const planned: { days: TripScheduleDayInput[]; params: TripInstanceParams }[] = [];
  for (const occurrenceDate of proposed) {
    if (spokenFor.has(occurrenceDate)) continue;
    const days = daysOnOccurrence(template.days, occurrenceDate, timeZone);
    const first = days[0];
    const last = days.at(-1);
    if (!first || !last) continue;
    if (occurrenceMeetsYard(boat.yard, days, timeZone)) {
      inTheYard.push(occurrenceDate);
      continue;
    }
    planned.push({
      days,
      params: {
        shopId: series.shopId,
        seriesId: series.id,
        seriesOccurrenceDate: occurrenceDate,
        courseId: template.trip.courseId ?? undefined,
        course,
        title: template.trip.title,
        description: template.trip.description ?? undefined,
        startsAt: first.startsAt,
        endsAt: last.endsAt,
        capacity: seats.capacity,
        plannedDives: template.trip.plannedDives,
        priceCents: template.trip.priceCents,
        depositCents: template.trip.depositCents,
        shopDefaultFields: template.trip.shopDefaultFields,
        minimumBookings: template.trip.minimumBookings,
        minimumDecisionHours: template.trip.minimumDecisionHours,
        // Every Saturday sells the same snorkel and ride-along seats.
        snorkelerPriceCents: template.trip.snorkelerPriceCents,
        riderPriceCents: template.trip.riderPriceCents,
        diverCapacity: seats.diverCapacity,
        cancellationWindowHours: template.trip.cancellationWindowHours,
        isPrivate: template.trip.isPrivate,
        // Else every self-guided instance would raise `uncrewed_departure`.
        selfGuided: template.trip.selfGuided,
        // A standing staged-deco charter keeps its silence about flying on
        // every instance (H-20260916-may-diveday-assert-about).
        exceedsNoDecoLimits: template.trip.exceedsNoDecoLimits,
        diveMode: template.trip.diveMode,
        lensId: template.trip.lensId,
        boatId: template.trip.boatId,
        // Every Saturday asks what the template asks, chosen or default.
        requirement: template.requirement,
        drafts: template.drafts,
        scheduleDays: days,
      },
    });
  }
  const created = await insertTripInstances(
    tx,
    planned.map(({ params }) => params),
  );
  // A standing crew sails each new date, asked again of its hours (`seatStandingCrew`), one date at a time.
  if (standingCrew.length > 0) {
    for (const [index, instance] of created.entries()) {
      const days = planned[index]?.days;
      if (!days) continue;
      await seatStandingCrew(tx, {
        shopId: series.shopId,
        tripId: instance.id,
        courseSession: Boolean(instance.courseId),
        days,
        crew: standingCrew,
      });
    }
  }
  if (created.length > 0) {
    await tx
      .update(tripSeries)
      .set({ occurrenceCount: series.occurrenceCount + created.length })
      .where(eq(tripSeries.id, series.id));
  }
  return { created, inTheYard };
}

/** What {@link materializeWindow} put on the board, and the dates the yard kept off it. */
type MaterializedWindow = {
  created: Array<typeof tripsWithDeleted.$inferSelect>;
  inTheYard: CalendarDate[];
};

/** A run's standing crew (`trip_series_crew`); empty without one. */
export async function getSeriesStandingCrew(
  db: AppDb | AppTransaction,
  shopId: string,
  seriesId: string,
): Promise<Array<{ personId: string; tripRole: TripCrewRole | null }>> {
  return db
    .select({ personId: tripSeriesCrew.personId, tripRole: tripSeriesCrew.tripRole })
    .from(tripSeriesCrew)
    .where(and(eq(tripSeriesCrew.seriesId, seriesId), eq(tripSeriesCrew.shopId, shopId)))
    .orderBy(asc(tripSeriesCrew.personId));
}

/** A trip's series and how many future still-scheduled instances it has; null for a one-off. */
export async function getTripSeriesSummary(
  db: AppDb,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
) {
  const [row] = await db
    .select({ series: tripSeries, timeZone: shops.timezone })
    .from(trips)
    .innerJoin(tripSeries, and(eq(tripSeries.id, trips.seriesId), eq(tripSeries.shopId, shopId)))
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  const [counts] = await db
    .select({
      scheduled: countWhere(eq(trips.status, "scheduled")),
      future: countWhere(sql`${trips.status} = 'scheduled' and ${trips.startsAt} >= ${now}`),
    })
    .from(trips)
    // Same reasoning as the skips read above: the shop condition travels with
    // the query, not with the caller's confidence in the series id.
    .where(and(eq(trips.seriesId, row.series.id), eq(trips.shopId, shopId)));
  // Who "Cancel every upcoming date" would reach, and how many of them have
  // money with the shop: the confirm says both before anybody taps it.
  const [reach] = await db
    .select({
      divers: count(bookings.id),
      paid: countWhere(inArray(bookingPayments.status, [...capturedPaymentStatuses])),
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .where(
      and(
        eq(trips.seriesId, row.series.id),
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, now),
        eq(bookings.shopId, shopId),
        seatNotCancelled,
      ),
    );
  // The names as well as the fact, so the panel can say who crews every date.
  const standingCrewNames = await db
    .select({ name: people.fullName })
    .from(tripSeriesCrew)
    .innerJoin(people, and(eq(people.id, tripSeriesCrew.personId), eq(people.shopId, shopId)))
    .where(and(eq(tripSeriesCrew.seriesId, row.series.id), eq(tripSeriesCrew.shopId, shopId)))
    .orderBy(asc(people.fullName), asc(people.id));
  return {
    ...row.series,
    standingCrew: standingCrewNames.length > 0,
    standingCrewNames: standingCrewNames.map((entry) => entry.name),
    scheduledCount: counts?.scheduled ?? 0,
    futureScheduledCount: counts?.future ?? 0,
    futureBookedCount: reach?.divers ?? 0,
    futurePaidCount: reach?.paid ?? 0,
    yardLine: await seriesYardLine(db, row.series, row.timeZone, now),
  };
}
