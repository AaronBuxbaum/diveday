import {
  and,
  asc,
  count,
  desc,
  eq,
  getViewSelectedFields,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  max,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { departuresMayBeAtSea } from "@/db/boarding/aboard-at-sea";
import { recordedRollCallRows } from "@/db/boarding/roll-call-history";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { queryAll, unshownOrder } from "@/db/platform/query-helpers";
import {
  boats,
  bookingPayments,
  bookings,
  courses,
  executedDives,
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
import { maxRecordedDiveNumber } from "@/lib/boarding/manifests";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { capturedPaymentStatuses } from "@/lib/money/payment-source";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { seatsWithinCertificate } from "@/lib/safety/boat-safety";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDaysBetween,
  isValidCalendarDate,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime, type WallTime, wallTimeToUtc } from "@/lib/time/zoned";
import {
  isValidWeeklyPattern,
  SERIES_HORIZON_DAYS,
  seriesFiresOn,
  seriesOccurrenceDates,
  type TripRecurrenceFrequency,
  type WeekdaySet,
} from "@/lib/trips/recurrence";
import {
  boatServiceWindow,
  firstHeldDayInWindow,
  hullHeldSpans,
  type ServiceWindow,
} from "@/lib/trips/service-window";
import { tripSiteList, tripSiteListChanged } from "@/lib/trips/trip-revision";
import { type BlowoutRefundMode, callDayBlowout } from "./blowouts";
import { recordSiteRunChange, tripSiteRunSnapshot } from "./trip-change-events";
import { lockTripRevisionNotificationFences } from "./trip-revision-notification-fence";
import {
  type CopiedRequirement,
  copiedRequirementColumns,
  insertTripInstance,
  insertTripInstances,
  type NewTrip,
  normalizedDiveCount,
  normalizedDiveDrafts,
  replaceTripDives,
  resolveCourse,
  type TripInstanceParams,
  type TripScheduleDayInput,
  validateBoat,
  validateDiveSites,
} from "./trips-create";
import { setTripCrew } from "./trips-crew";
import { getTripCrewAssignments, getTripCrewAssignmentsByTrip } from "./trips-crew-reads";
import { seatStandingCrew } from "./trips-crew-standing";
import {
  boatCertifiedPassengers,
  boatServiceWindowOf,
  liveBookingJoin,
  seatNotCancelled,
} from "./trips-queries";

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
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day, hour: wall.hour, minute: wall.minute };
}

/**
 * The template's meeting days re-placed on a new date: offsets from its actual first day, rebuilt from
 * wall-clock parts so a daylight-saving change keeps the published hour.
 */
function daysOnOccurrence(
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
): Promise<InstanceTemplate | null> {
  // The template's requirement row rides on the same read: a
  // second statement would cost the batched roll one more round trip.
  const [row] = await tx
    .select({ trip: getViewSelectedFields(trips), requirement: copiedRequirementColumns })
    .from(trips)
    .leftJoin(
      tripRequirements,
      and(eq(tripRequirements.tripId, trips.id), eq(tripRequirements.shopId, trips.shopId)),
    )
    .where(and(eq(trips.seriesId, seriesId), eq(trips.shopId, shopId)))
    .orderBy(desc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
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
async function materializeWindow(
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

  const template = await loadTemplate(tx, series.shopId, series.id);
  if (!template) return null;
  const { ok, course } = await resolveCourse(
    tx,
    series.shopId,
    template.trip.courseId ?? undefined,
  );
  if (!ok) return null;
  // Every rolled departure starts inside the certificate (H-20261009-certificate-caps-seats): the template may predate it.
  const seats = seatsWithinCertificate(
    { capacity: template.trip.capacity, diverCapacity: template.trip.diverCapacity },
    await boatCertifiedPassengers(tx, series.shopId, template.trip.boatId),
  );

  const spokenFor = await spokenForDates(tx, series, input);
  // The run's own standing crew, never the furthest-out date's: a date the
  // roll had to leave short must not become every later date's crew.
  const standingCrew = await getSeriesStandingCrew(tx, series.shopId, series.id);
  // A hull in the yard sails nothing: weeks touching the window are left off, not skipped, and returned.
  const inTheYard: CalendarDate[] = [];
  const yard = await boatServiceWindowOf(tx, series.shopId, template.trip.boatId, {
    lock: true,
  });

  // One batch insert: a daily run over the horizon is 121 departures.
  const planned: { days: TripScheduleDayInput[]; params: TripInstanceParams }[] = [];
  for (const occurrenceDate of proposed) {
    if (spokenFor.has(occurrenceDate)) continue;
    const days = daysOnOccurrence(template.days, occurrenceDate, timeZone);
    const first = days[0];
    const last = days.at(-1);
    if (!first || !last) continue;
    if (occurrenceMeetsYard(yard, days, timeZone)) {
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

export type NewTripSeries = Omit<NewTrip, "startsAt" | "endsAt" | "scheduleDays"> & {
  frequency: TripRecurrenceFrequency;
  intervalWeeks: number;
  /** Which weekdays each firing week departs on (src/lib/trips/recurrence.ts bitmask). */
  weekdays: WeekdaySet;
  /** Shop-local date the cadence is counted from — the phase, not necessarily a departure. */
  anchorDate: CalendarDate;
  /** Shop-local last date, or null for a series that simply keeps going. */
  endsOn: CalendarDate | null;
  /** The shop's own zone; every occurrence date is resolved through it. */
  timeZone: string;
  /** One occurrence's wall-clock shape on `anchorDate`; every generated date re-places it. */
  template: { startsAt: Date; endsAt: Date; scheduleDays?: TripScheduleDayInput[] };
};

/** {@link createTripSeries}'s refusal: its hull is in the yard; names the first such shop-local day. */
export type SeriesBoatOutOfService = { refusal: "boat_out_of_service"; firstDay: CalendarDate };

/** Whether a {@link createTripSeriesOrRefusal} result is the hull-in-the-yard refusal. */
export function isSeriesBoatOutOfService(result: unknown): result is SeriesBoatOutOfService {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { refusal?: unknown }).refusal === "boat_out_of_service"
  );
}

/**
 * One `trip_series` row plus an independent trip per cadence date in the horizon, in one transaction
 * (20260810-open-ended-recurring-trips). Null on `createTrip`'s failures or no dates; refuses the whole
 * series when its hull is in the yard on any week it would add, rather than leave a silent gap.
 */
export async function createTripSeries(db: AppDb, input: NewTripSeries) {
  const result = await createTripSeriesOrRefusal(db, input);
  return isSeriesBoatOutOfService(result) ? null : result;
}

/** {@link createTripSeries}, naming the hull-in-the-yard refusal rather than folding it into null. */
export async function createTripSeriesOrRefusal(db: AppDb, input: NewTripSeries) {
  return db.transaction(async (tx) => {
    if (!isValidWeeklyPattern({ intervalWeeks: input.intervalWeeks, weekdays: input.weekdays })) {
      return null;
    }
    if (!isValidCalendarDate(input.anchorDate)) return null;
    if (input.endsOn !== null && !isValidCalendarDate(input.endsOn)) return null;
    const { ok, course } = await resolveCourse(tx, input.shopId, input.courseId);
    if (!ok) return null;
    const plannedDives = normalizedDiveCount(input.plannedDives, course !== null);
    if (!plannedDives) return null;
    const drafts = normalizedDiveDrafts(plannedDives, input.dives);
    if (!(await validateDiveSites(tx, input.shopId, drafts))) return null;
    // Another shop's hull is refused as a bad form before the yard is asked.
    if (!(await validateBoat(tx, input.shopId, input.boatId))) return null;

    const [series] = await tx
      .insert(tripSeries)
      .values({
        shopId: input.shopId,
        title: input.title,
        frequency: input.frequency,
        intervalWeeks: input.intervalWeeks,
        weekdayMask: input.weekdays,
        anchorDate: input.anchorDate,
        endsOn: input.endsOn,
        occurrenceCount: 0,
      })
      .returning();
    if (!series) throw new Error("createTripSeries: insert returned no row");

    // The seed instance is written directly, on the first cadence date on or after the anchor.
    const [seedDate] =
      seriesOccurrenceDates({
        anchorDate: input.anchorDate,
        pattern: { intervalWeeks: input.intervalWeeks, weekdays: input.weekdays },
        from: input.anchorDate,
        through: shiftCalendarDate(input.anchorDate, SERIES_HORIZON_DAYS),
        endsOn: input.endsOn,
      }) ?? [];
    if (!seedDate) return null;

    const templateDays = input.template.scheduleDays?.length
      ? input.template.scheduleDays
      : [{ startsAt: input.template.startsAt, endsAt: input.template.endsAt }];
    if (input.boatId) {
      // Every leg of every week, each holding the hull from its start's day
      // through its end's.
      const everyLeg = seriesOccurrenceDates({
        anchorDate: input.anchorDate,
        pattern: { intervalWeeks: input.intervalWeeks, weekdays: input.weekdays },
        from: seedDate,
        through: shiftCalendarDate(seedDate, SERIES_HORIZON_DAYS),
        endsOn: input.endsOn,
      })?.flatMap((date) => daysOnOccurrence(templateDays, date, input.timeZone));
      // No dates at all is refused below as null: the seed already had one.
      if (!everyLeg) return null;
      const firstDay = firstHeldDayInWindow(
        await boatServiceWindowOf(tx, input.shopId, input.boatId, { lock: true }),
        hullHeldSpans(everyLeg, input.timeZone),
      );
      if (firstDay) return { refusal: "boat_out_of_service", firstDay } as const;
    }

    const seedDays = daysOnOccurrence(
      input.template.scheduleDays?.length
        ? input.template.scheduleDays
        : [{ startsAt: input.template.startsAt, endsAt: input.template.endsAt }],
      seedDate,
      input.timeZone,
    );
    const seedFirst = seedDays[0];
    const seedLast = seedDays.at(-1);
    if (!seedFirst || !seedLast) return null;
    const seed = await insertTripInstance(tx, {
      shopId: input.shopId,
      seriesId: series.id,
      seriesOccurrenceDate: seedDate,
      courseId: input.courseId,
      course,
      title: input.title,
      description: input.description,
      startsAt: seedFirst.startsAt,
      endsAt: seedLast.endsAt,
      capacity: input.capacity,
      plannedDives,
      priceCents: input.priceCents,
      depositCents: input.depositCents,
      snorkelerPriceCents: input.snorkelerPriceCents,
      riderPriceCents: input.riderPriceCents,
      shopDefaultFields: input.shopDefaultFields,
      minimumBookings: input.minimumBookings,
      minimumDecisionHours: input.minimumDecisionHours,
      cancellationWindowHours: input.cancellationWindowHours,
      isPrivate: input.isPrivate,
      diveMode: input.diveMode,
      lensId: input.lensId ?? null,
      boatId: input.boatId,
      drafts,
      scheduleDays: seedDays,
    });
    await tx.update(tripSeries).set({ occurrenceCount: 1 }).where(eq(tripSeries.id, series.id));

    // Measured from the series' first date, not today, so next season's run lands whole.
    const rest = await materializeWindow(tx, {
      series: { ...series, occurrenceCount: 1 },
      timeZone: input.timeZone,
      from: seedDate,
      through: shiftCalendarDate(seedDate, SERIES_HORIZON_DAYS),
    });
    // `inTheYard` is always empty here: a yard week was refused above.
    if (!rest) return null;
    return { series, trips: [seed, ...rest.created] };
  });
}

export type SeriesRollResult = {
  created: number;
  /** Dates left off because the hull is in the yard; not closed, so a later roll can add them. */
  inTheYard: CalendarDate[];
};

/**
 * Roll one series' horizon forward to `SERIES_HORIZON_DAYS` from today; idempotent. Starts at today, so past
 * deleted dates never return. Null when unknown, with no template, or with an archived course.
 */
export async function rollSeriesForward(
  db: AppDb,
  shopId: string,
  seriesId: string,
  now: Date = nowDate(),
): Promise<SeriesRollResult | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ series: tripSeries, timeZone: shops.timezone })
      .from(tripSeries)
      .innerJoin(shops, eq(shops.id, tripSeries.shopId))
      .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
      .limit(1)
      // Load-bearing lock: `materializeWindow` reads then inserts, so two overlapping passes under READ COMMITTED
      // (nightly cron and a staff save) would both fill the same slots with duplicate bookable departures.
      // The series row is locked because the missing trips have no row; `createTripSeries` already holds it.
      .for("update");
    if (!row) return null;
    const today = calendarDateInTimezone(now, row.timeZone);
    const created = await materializeWindow(tx, {
      series: row.series,
      timeZone: row.timeZone,
      from: today,
      through: shiftCalendarDate(today, SERIES_HORIZON_DAYS),
    });
    if (!created) return null;
    return { created: created.created.length, inTheYard: created.inTheYard };
  });
}

export type SeriesSweepResult = {
  seriesConsidered: number;
  seriesExtended: number;
  tripsCreated: number;
  failures: number;
  /** Runs that were due but did not fit in this pass — zero on a healthy night. */
  deferred: number;
  /** Cadence dates in reach left off because the hull is in the yard. */
  yardDatesLeftOff: number;
};

/** How many runs one nightly pass rolls: generous, so no shop's schedule pushes another's off the 60-second end. */
const SERIES_SWEEP_LIMIT = 500;

/** The nightly pass behind `/api/cron/trip-series`; `docs/engineering/code-notes/db-trips-trips-series.md`. */
export async function rollAllSeriesForward(
  db: AppDb,
  now: Date = nowDate(),
): Promise<SeriesSweepResult> {
  const cutoff = calendarDateInTimezone(shiftDaysUtc(now, -1), "UTC");
  // A cadence that cannot generate (a pre-migration row) is left out, or it would fail every night.
  const runnable = and(
    gt(tripSeries.weekdayMask, 0),
    ne(tripSeries.anchorDate, ""),
    or(isNull(tripSeries.endsOn), gte(tripSeries.endsOn, cutoff)),
  );
  const candidates = await db
    .select({ id: tripSeries.id, shopId: tripSeries.shopId })
    .from(tripSeries)
    .where(runnable)
    // `nulls first` in raw SQL: Drizzle's `asc()` appends its own keyword. Never-rolled runs go first.
    .orderBy(...unshownOrder(sql`${tripSeries.lastRolledAt} asc nulls first`, asc(tripSeries.id)))
    .limit(SERIES_SWEEP_LIMIT + 1);

  const batch = candidates.slice(0, SERIES_SWEEP_LIMIT);
  const summary: SeriesSweepResult = {
    seriesConsidered: batch.length,
    seriesExtended: 0,
    tripsCreated: 0,
    failures: 0,
    // One extra row says whether anything waited; the next pass takes it first.
    deferred: candidates.length > SERIES_SWEEP_LIMIT ? candidates.length - SERIES_SWEEP_LIMIT : 0,
    yardDatesLeftOff: 0,
  };
  for (const candidate of batch) {
    const result = await rollSeriesForward(db, candidate.shopId, candidate.id, now);
    // Stamped whatever happened, so a series that fails every night still goes
    // to the back of the queue instead of holding the front of it.
    await db
      .update(tripSeries)
      .set({ lastRolledAt: now })
      .where(and(eq(tripSeries.id, candidate.id), eq(tripSeries.shopId, candidate.shopId)));
    if (!result) {
      summary.failures += 1;
      continue;
    }
    summary.yardDatesLeftOff += result.inTheYard.length;
    if (result.created > 0) {
      summary.seriesExtended += 1;
      summary.tripsCreated += result.created;
    }
  }
  return summary;
}

/** Whole days added to an instant, for a UTC-only pre-filter bound. */
function shiftDaysUtc(instant: Date, days: number): Date {
  return new Date(instant.getTime() + days * 86_400_000);
}

/** Close a cadence slot for good, inside `deleteTrip`'s transaction; no-op without a slot. */
export async function recordSeriesSkip(
  tx: AppTransaction,
  trip: { shopId: string; seriesId: string | null; seriesOccurrenceDate: string | null },
): Promise<void> {
  if (!trip.seriesId || !trip.seriesOccurrenceDate) return;
  await tx
    .insert(tripSeriesSkips)
    .values({
      shopId: trip.shopId,
      seriesId: trip.seriesId,
      occurrenceDate: trip.seriesOccurrenceDate,
    })
    .onConflictDoNothing();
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
      scheduled: sql<number>`count(*) filter (where ${trips.status} = 'scheduled')::int`,
      future: sql<number>`count(*) filter (where ${trips.status} = 'scheduled' and ${trips.startsAt} >= ${now})::int`,
    })
    .from(trips)
    // Same reasoning as the skips read above: the shop condition travels with
    // the query, not with the caller's confidence in the series id.
    .where(and(eq(trips.seriesId, row.series.id), eq(trips.shopId, shopId)));
  // Who "Cancel every upcoming date" would reach, and how many of them have
  // money with the shop: the confirm says both before anybody taps it.
  const [reach] = await db
    .select({
      divers: sql<number>`count(${bookings.id})::int`,
      paid: sql<number>`count(${bookings.id}) filter (where ${inArray(bookingPayments.status, [...capturedPaymentStatuses])})::int`,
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

/** A repeating trip the public schedule can say keeps running past its horizon. */
export type RunningPublicSeries = {
  /** The furthest-out public date's title: what the board calls it now. */
  title: string;
  intervalWeeks: number;
  weekdayMask: WeekdaySet;
};

/**
 * Open-ended runs with a generating cadence and a public scheduled live date ahead, so the schedule's last
 * month can say they keep running. At most `limit`, soonest first.
 */
export async function listRunningPublicSeries(
  db: AppDb,
  shopId: string,
  now: Date = nowDate(),
  limit = 3,
): Promise<RunningPublicSeries[]> {
  // One row per run: `DISTINCT ON` keeps each run's furthest date; the window keeps its soonest.
  const rows = await db
    .selectDistinctOn([trips.seriesId], {
      seriesId: tripSeries.id,
      intervalWeeks: tripSeries.intervalWeeks,
      weekdayMask: tripSeries.weekdayMask,
      title: trips.title,
      soonest: sql<Date>`min(${trips.startsAt}) over (partition by ${trips.seriesId})`.mapWith(
        trips.startsAt,
      ),
    })
    .from(tripSeries)
    .innerJoin(trips, and(eq(trips.seriesId, tripSeries.id), eq(trips.shopId, tripSeries.shopId)))
    .where(
      and(
        eq(tripSeries.shopId, shopId),
        isNull(tripSeries.endsOn),
        // The sweep's own `runnable` test (`rollAllSeriesForward`): a run it
        // never considers is not one the board may promise more of.
        gt(tripSeries.weekdayMask, 0),
        ne(tripSeries.anchorDate, ""),
        eq(trips.status, "scheduled"),
        eq(trips.isPrivate, false),
        gt(trips.startsAt, now),
      ),
    )
    .orderBy(trips.seriesId, desc(trips.startsAt), asc(trips.title), asc(trips.id));
  const bySeries = new Map<string, RunningPublicSeries>();
  // Soonest-running first, as the board's end lists them.
  for (const row of rows.sort((a, b) => a.soonest.getTime() - b.soonest.getTime())) {
    bySeries.set(row.seriesId, {
      title: row.title,
      intervalWeeks: row.intervalWeeks,
      weekdayMask: row.weekdayMask,
    });
  }
  if (bySeries.size === 0) return [];
  // One read for every run's template, not one per run: this sits in the
  // public schedule's body.
  const rollable = await seriesTemplatesThatCanRoll(db, shopId, [...bySeries.keys()]);
  return [...bySeries]
    .filter(([seriesId]) => rollable.has(seriesId))
    .slice(0, limit)
    .map(([, entry]) => entry);
}

/** Runs whose furthest-out date's course is still active, so the roll can copy them. */
async function seriesTemplatesThatCanRoll(
  db: AppDb,
  shopId: string,
  seriesIds: string[],
): Promise<Set<string>> {
  const templates = await db
    .selectDistinctOn([trips.seriesId], {
      seriesId: trips.seriesId,
      courseId: trips.courseId,
      courseActive: courses.isActive,
    })
    .from(trips)
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, trips.shopId)))
    .where(and(inArray(trips.seriesId, seriesIds), eq(trips.shopId, shopId)))
    .orderBy(trips.seriesId, desc(trips.startsAt), asc(trips.title), asc(trips.id));
  return new Set(
    templates
      .filter((template) => template.courseId === null || template.courseActive === true)
      .flatMap((template) => (template.seriesId ? [template.seriesId] : [])),
  );
}

/** The series row itself, scoped to a shop — cadence for a horizon-roll. */
export async function getTripSeriesById(db: AppDb, shopId: string, seriesId: string) {
  const [row] = await db
    .select()
    .from(tripSeries)
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/** The furthest-out instance of a series — the template a new date is copied from. */
export async function getLatestSeriesInstance(db: AppDb, shopId: string, seriesId: string) {
  const [row] = await db
    .select()
    .from(trips)
    .where(and(eq(trips.seriesId, seriesId), eq(trips.shopId, shopId)))
    .orderBy(desc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
  return row ?? null;
}

/** An upcoming date no longer on the cadence; `booked` is why cancelling is offered, not done. */
export type OffCadenceSeriesTrip = {
  id: string;
  title: string;
  startsAt: Date;
  occurrenceDate: CalendarDate;
  booked: number;
};

/**
 * Still-scheduled future instances whose slot the cadence no longer fires on, after staff narrow a run.
 * Judged on `series_occurrence_date`, not `starts_at`; slotless instances and ones possibly at sea
 * (`departureMayBeAtSea`, H-20261015-aboard-diver-removal-at) are left out.
 */
export async function listOffCadenceSeriesTrips(
  db: AppDb,
  shopId: string,
  seriesId: string,
  now: Date = nowDate(),
): Promise<OffCadenceSeriesTrip[]> {
  const [series] = await db
    .select()
    .from(tripSeries)
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  if (!series) return [];
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      occurrenceDate: tripsWithDeleted.seriesOccurrenceDate,
      booked: count(bookings.id),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), seatNotCancelled))
    .where(
      and(
        and(
          eq(tripsWithDeleted.seriesId, seriesId),
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.startsAt, now),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  const cadence = {
    anchorDate: series.anchorDate,
    pattern: { intervalWeeks: series.intervalWeeks, weekdays: series.weekdayMask },
    endsOn: series.endsOn,
  };
  const offCadence = rows.filter(
    (row): row is typeof row & { occurrenceDate: string } =>
      row.occurrenceDate !== null && !seriesFiresOn(cadence, row.occurrenceDate),
  );
  const atSea = await departuresMayBeAtSea(db, {
    shopId,
    departures: offCadence.map((row) => ({ tripId: row.id, startsAt: row.startsAt })),
    now,
  });
  return offCadence.filter((row) => !atSea.has(row.id)).map((row) => ({ ...row }));
}

/** What "Cancel every upcoming date" and "Take them off" did. */
export type SeriesCancelResult = {
  /** Dates taken off the board, each with its own cascade record. */
  cancelled: number;
  /** Dates that could not be called (underway, or the call failed) and still stand. */
  skipped: number;
  /** Booked divers the cancelled dates reached, one message each. */
  divers: number;
  /** The dates taken off the board, for their activity lines. */
  tripIds: string[];
};

/** Who is calling a run's dates off, and the seams a test replaces. */
export type SeriesCallOffInput = {
  shopId: string;
  seriesId: string;
  /** A staffer's act, never a system pass: the crew's news names them. */
  calledByPersonId: string;
  now?: Date;
  /** Injectable for tests; default to the configured provider and Stripe seam. */
  provider?: NotificationProvider;
  checkout?: CheckoutProvider;
  /** Refunds now or held for a refund holder (H-20261013-call-off-queues-refunds); absent means now. */
  refunds?: BlowoutRefundMode;
};

/** Send these dates through the blow-out cascade as a run that stopped (cause `run_ended`). */
async function callOffSeriesDates(
  db: AppDb,
  input: SeriesCallOffInput,
  upcoming: readonly { id: string }[],
  now: Date,
): Promise<SeriesCancelResult> {
  if (upcoming.length === 0) return { cancelled: 0, skipped: 0, divers: 0, tripIds: [] };
  const results = await callDayBlowout(db, {
    shopId: input.shopId,
    tripIds: upcoming.map((trip) => trip.id),
    calledByPersonId: input.calledByPersonId,
    cause: "run_ended",
    now,
    provider: input.provider,
    checkout: input.checkout,
    refunds: input.refunds,
  });
  const tripIds: string[] = [];
  let divers = 0;
  for (const { tripId, outcome } of results) {
    if (!outcome.ok) continue;
    tripIds.push(tripId);
    divers += outcome.total;
  }
  return { cancelled: tripIds.length, skipped: results.length - tripIds.length, divers, tripIds };
}

/**
 * Cancel the off-cadence dates through the blow-out cascade (H-20261013-cancelling-a-run-refunds).
 * Re-derives the list rather than trusting form ids; the cascade re-checks each date under its row lock.
 */
export async function cancelOffCadenceSeriesTrips(
  db: AppDb,
  input: SeriesCallOffInput,
): Promise<SeriesCancelResult> {
  const now = input.now ?? nowDate();
  const stale = await listOffCadenceSeriesTrips(db, input.shopId, input.seriesId, now);
  return callOffSeriesDates(db, input, stale, now);
}

export type SeriesCadencePatch = {
  intervalWeeks: number;
  weekdays: WeekdaySet;
  /** The new last date, or null to let the run keep going. */
  endsOn: CalendarDate | null;
};

export type SeriesCadenceUpdate = {
  /** Dates the widened cadence put on the board in the same call. */
  created: number;
  /** Upcoming dates the narrowed cadence no longer fires on — offered, never cancelled here. */
  offCadence: number;
};

/** Change a series' weekdays, interval and end; `docs/engineering/code-notes/db-trips-trips-series.md`. */
export async function editSeriesCadence(
  db: AppDb,
  shopId: string,
  seriesId: string,
  patch: SeriesCadencePatch,
  now: Date = nowDate(),
): Promise<SeriesCadenceUpdate | null> {
  if (!isValidWeeklyPattern({ intervalWeeks: patch.intervalWeeks, weekdays: patch.weekdays })) {
    return null;
  }
  if (patch.endsOn !== null && !isValidCalendarDate(patch.endsOn)) return null;
  const [row] = await db
    .select({ id: tripSeries.id })
    .from(tripSeries)
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  if (!row) return null;

  await db
    .update(tripSeries)
    .set({
      intervalWeeks: patch.intervalWeeks,
      weekdayMask: patch.weekdays,
      endsOn: patch.endsOn,
    })
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)));

  const rolled = await rollSeriesForward(db, shopId, seriesId, now);
  const offCadence = await listOffCadenceSeriesTrips(db, shopId, seriesId, now);
  return { created: rolled?.created ?? 0, offCadence: offCadence.length };
}

/**
 * Stop a series (`ends_on` = today in the shop's zone; existing dates stay) or restart it (clears `ends_on` and
 * refills the horizon). Null when unknown; `created` counts restarted dates.
 */
export async function setSeriesRepeat(
  db: AppDb,
  shopId: string,
  seriesId: string,
  keepRepeating: boolean,
  now: Date = nowDate(),
): Promise<SeriesRollResult | null> {
  const [row] = await db
    .select({ id: tripSeries.id, timeZone: shops.timezone })
    .from(tripSeries)
    .innerJoin(shops, eq(shops.id, tripSeries.shopId))
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  await db
    .update(tripSeries)
    .set({ endsOn: keepRepeating ? null : calendarDateInTimezone(now, row.timeZone) })
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)));
  if (!keepRepeating) return { created: 0, inTheYard: [] };
  return (await rollSeriesForward(db, shopId, seriesId, now)) ?? { created: 0, inTheYard: [] };
}

/** Cancel every future still-scheduled instance; `docs/engineering/code-notes/db-trips-trips-series.md`. */
export async function cancelFutureSeriesTrips(
  db: AppDb,
  input: SeriesCallOffInput,
): Promise<SeriesCancelResult | null> {
  const now = input.now ?? nowDate();
  // Which dates to call is read before the repeat stops, so the dates and the
  // stop are one decision; the run still stops before any date is called.
  const upcoming = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.seriesId, input.seriesId),
        eq(trips.shopId, input.shopId),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const stopped = await setSeriesRepeat(db, input.shopId, input.seriesId, false, now);
  if (!stopped) return null;
  return callOffSeriesDates(db, input, upcoming, now);
}

export type SeriesCrewApplyResult = { updated: number; skipped: number };

/**
 * Give a run a standing crew (ADR 20260810-open-ended-recurring-trips) on every future date and every date the
 * roll adds. Each date goes through `setTripCrew`; a conflicting date keeps its crew and counts as skipped.
 * `standing: false` turns it off without changing any date. Null when the trip is not in this series.
 */
export async function setSeriesStandingCrew(
  db: AppDb,
  input: {
    shopId: string;
    seriesId: string;
    sourceTripId: string;
    standing: boolean;
    actorPersonId: string | null;
    now?: Date;
  },
): Promise<SeriesCrewApplyResult | null> {
  const now = input.now ?? nowDate();
  const [source] = await db
    .select({ id: trips.id })
    .from(trips)
    .innerJoin(tripSeries, eq(tripSeries.id, trips.seriesId))
    .where(
      and(
        eq(trips.id, input.sourceTripId),
        eq(trips.shopId, input.shopId),
        eq(trips.seriesId, input.seriesId),
        eq(tripSeries.shopId, input.shopId),
      ),
    )
    .limit(1);
  if (!source) return null;
  const crew = input.standing
    ? await getTripCrewAssignments(db, input.shopId, input.sourceTripId)
    : [];
  // A date with nobody on it has no crew to stand: turning it "on" from there
  // would strip every upcoming date's own crew, so it stays off instead.
  const standing = input.standing && crew.length > 0;
  // The run's crew is written whole: the rows are the switch, so "off" is none.
  await db.transaction(async (tx) => {
    await tx
      .delete(tripSeriesCrew)
      .where(
        and(eq(tripSeriesCrew.seriesId, input.seriesId), eq(tripSeriesCrew.shopId, input.shopId)),
      );
    if (standing) {
      await tx.insert(tripSeriesCrew).values(
        crew.map((member) => ({
          shopId: input.shopId,
          seriesId: input.seriesId,
          personId: member.personId,
          tripRole: member.tripRole,
        })),
      );
    }
  });
  if (!standing) return { updated: 0, skipped: 0 };

  const siblings = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.seriesId, input.seriesId),
        eq(trips.shopId, input.shopId),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, now),
        ne(trips.id, input.sourceTripId),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const wanted = crewKey(crew);
  // Every date's crew in one read, not one per date; the writes stay one at a
  // time, each through `setTripCrew`.
  const crewByTrip = await getTripCrewAssignmentsByTrip(
    db,
    input.shopId,
    siblings.map((sibling) => sibling.id),
  );
  let updated = 0;
  let skipped = 0;
  for (const sibling of siblings) {
    // A date already crewed exactly so is left alone: no write, no news.
    if (crewKey(crewByTrip.get(sibling.id) ?? []) === wanted) {
      updated += 1;
      continue;
    }
    const saved = await setTripCrew(
      db,
      input.shopId,
      sibling.id,
      crew.map((member) => ({ personId: member.personId, tripRole: member.tripRole })),
      { actorPersonId: input.actorPersonId, now, requireScheduledShift: true },
    );
    if (saved) updated += 1;
    else skipped += 1;
  }
  return { updated, skipped };
}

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

/** A crew as one comparable string: who, and the job each does. */
function crewKey(crew: readonly { personId: string; tripRole: TripCrewRole | null }[]): string {
  return crew
    .map((member) => `${member.personId}:${member.tripRole ?? ""}`)
    .sort()
    .join(",");
}

export type SeriesDetailApplyResult = { updated: number; skipped: number };

/**
 * Copy one date's details onto every future still-scheduled sibling; date, crew, roster and status stay.
 * Seats stop at each hull's certificate (H-20261009-certificate-caps-seats); a sibling holding more is skipped.
 */
export async function applyDetailsToFutureSeries(
  db: AppDb,
  shopId: string,
  seriesId: string,
  sourceTripId: string,
  now: Date = nowDate(),
  /** Who applied it, for each moved date's site-change ledger entry. */
  actorPersonId: string | null = null,
): Promise<SeriesDetailApplyResult | null> {
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(trips)
      .where(
        and(eq(trips.id, sourceTripId), eq(trips.shopId, shopId), eq(trips.seriesId, seriesId)),
      )
      .limit(1);
    if (!source) return null;
    const sourceDives = await tx
      .select()
      .from(tripDives)
      .where(eq(tripDives.tripId, sourceTripId))
      .orderBy(asc(tripDives.diveNumber));
    const drafts = sourceDives.map((dive) => ({
      diveNumber: dive.diveNumber,
      title: dive.title,
      diveSiteId: dive.diveSiteId,
      description: dive.description,
      travelMinutes: dive.travelMinutes,
    }));

    const siblingScope = and(
      eq(tripsWithDeleted.seriesId, seriesId),
      eq(tripsWithDeleted.shopId, shopId),
      eq(tripsWithDeleted.status, "scheduled"),
      gte(tripsWithDeleted.startsAt, now),
      ne(tripsWithDeleted.id, sourceTripId),
    );
    // Candidate ids first, then revision fences in sorted order: a reschedule takes its fence before the trip row.
    const candidateIds = await tx
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(and(isNull(tripsWithDeleted.deletedAt), siblingScope))
      .orderBy(asc(tripsWithDeleted.id));
    const candidateTripIds = candidateIds.map((candidate) => candidate.id);
    await lockTripRevisionNotificationFences(tx, shopId, candidateTripIds);

    // Lock every sibling (`for no key update`) before counting seats, rechecking eligibility after any wait.
    await tx
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(
        and(
          isNull(tripsWithDeleted.deletedAt),
          siblingScope,
          inArray(tripsWithDeleted.id, candidateTripIds),
        ),
      )
      .orderBy(asc(tripsWithDeleted.id))
      .for("no key update");
    const siblings = await tx
      .select({
        id: tripsWithDeleted.id,
        diverCapacity: tripsWithDeleted.diverCapacity,
        certifiedPassengers: boats.certifiedPassengers,
        booked: count(bookings.id),
      })
      .from(tripsWithDeleted)
      .leftJoin(
        boats,
        and(eq(boats.id, tripsWithDeleted.boatId), eq(boats.shopId, tripsWithDeleted.shopId)),
      )
      // The seats somebody is holding, as everywhere else: a no-show has
      // released theirs (`seatHeld`).
      .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
      .where(
        and(
          isNull(tripsWithDeleted.deletedAt),
          siblingScope,
          inArray(tripsWithDeleted.id, candidateTripIds),
        ),
      )
      .groupBy(tripsWithDeleted.id, boats.id)
      .orderBy(asc(tripsWithDeleted.id));

    // A bulk apply must not orphan a sibling's roll-call checkpoints (CR-006), as `editTrip`.
    const siblingIds = siblings.map((sibling) => sibling.id);
    // Divers and crew alike, as the single edit reads them (`recordedRollCallRows`).
    const siblingCheckpoints = await recordedRollCallRows(tx, shopId, siblingIds);
    const checkpointsByTrip = new Map<string, typeof siblingCheckpoints>();
    for (const row of siblingCheckpoints) {
      const list = checkpointsByTrip.get(row.tripId) ?? [];
      list.push(row);
      checkpointsByTrip.set(row.tripId, list);
    }

    const executedByTrip = new Map(
      siblingIds.length === 0
        ? []
        : (
            await tx
              .select({ tripId: executedDives.tripId, lastDive: max(executedDives.diveNumber) })
              .from(executedDives)
              .where(
                and(
                  eq(executedDives.shopId, shopId),
                  inArray(executedDives.tripId, siblingIds),
                  isNull(executedDives.deletedAt),
                ),
              )
              .groupBy(executedDives.tripId)
          ).map((row) => [row.tripId, row.lastDive ?? 0] as const),
    );

    // Prior dive plans, so the calendar revision moves only for siblings whose sites change.
    const siblingDives =
      siblingIds.length > 0
        ? await tx
            .select({
              tripId: tripDives.tripId,
              diveNumber: tripDives.diveNumber,
              diveSiteId: tripDives.diveSiteId,
            })
            .from(tripDives)
            .where(inArray(tripDives.tripId, siblingIds))
        : [];
    const divesByTrip = new Map<string, Array<{ diveNumber: number; diveSiteId: string | null }>>();
    for (const row of siblingDives) {
      const list = divesByTrip.get(row.tripId) ?? [];
      list.push({ diveNumber: row.diveNumber, diveSiteId: row.diveSiteId });
      divesByTrip.set(row.tripId, list);
    }
    const sourceSites = tripSiteList(drafts);

    let updated = 0;
    let skipped = 0;
    for (const sibling of siblings) {
      // Seats stop at each hull's certificate (H-20261009-certificate-caps-seats), divers-only limit too.
      const seats = seatsWithinCertificate(
        { capacity: source.capacity, diverCapacity: sibling.diverCapacity },
        sibling.certifiedPassengers,
      );
      if (seats.capacity < sibling.booked) {
        skipped += 1;
        continue;
      }
      const recordedDiveCount = Math.max(
        maxRecordedDiveNumber(checkpointsByTrip.get(sibling.id) ?? []),
        executedByTrip.get(sibling.id) ?? 0,
      );
      if (source.plannedDives < recordedDiveCount) {
        skipped += 1;
        continue;
      }
      const siteListMoved = tripSiteListChanged(
        tripSiteList(divesByTrip.get(sibling.id) ?? []),
        sourceSites,
      );
      await tx
        .update(tripsWithDeleted)
        .set({
          title: source.title,
          description: source.description,
          capacity: seats.capacity,
          diverCapacity: seats.diverCapacity,
          plannedDives: source.plannedDives,
          priceCents: source.priceCents,
          depositCents: source.depositCents,
          cancellationWindowHours: source.cancellationWindowHours,
        })
        .where(and(eq(tripsWithDeleted.id, sibling.id), eq(tripsWithDeleted.shopId, shopId)));
      await replaceTripDives(tx, shopId, sibling.id, drafts);
      // Each date whose run of sites moved tells its own divers.
      if (siteListMoved) {
        await recordSiteRunChange(tx, {
          shopId,
          tripId: sibling.id,
          before: await tripSiteRunSnapshot(
            tx,
            shopId,
            tripSiteList(divesByTrip.get(sibling.id) ?? []),
          ),
          after: await tripSiteRunSnapshot(tx, shopId, sourceSites),
          actorPersonId,
          occurredAt: now,
        });
      }
      updated += 1;
    }
    return { updated, skipped };
  });
}
