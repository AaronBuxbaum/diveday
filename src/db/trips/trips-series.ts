import { eq } from "drizzle-orm";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { tripSeries, tripSeriesSkips } from "@/db/schema";
import { fieldOf } from "@/lib/platform/unknown-value";
import {
  type CalendarDate,
  isValidCalendarDate,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import {
  isValidWeeklyPattern,
  SERIES_HORIZON_DAYS,
  seriesOccurrenceDates,
  type TripRecurrenceFrequency,
  type WeekdaySet,
} from "@/lib/trips/recurrence";
import { firstHeldDayInWindow, hullHeldSpans } from "@/lib/trips/service-window";
import {
  insertTripInstance,
  type NewTrip,
  normalizedDiveCount,
  normalizedDiveDrafts,
  resolveCourse,
  type TripScheduleDayInput,
  validateBoat,
  validateDiveSites,
} from "./trips-create";
import { boatServiceWindowOf } from "./trips-queries";
import { daysOnOccurrence, materializeWindow } from "./trips-series-materialize";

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
  return fieldOf(result, "refusal") === "boat_out_of_service";
}

/**
 * One `trip_series` row plus an independent trip per cadence date in the horizon, in one transaction
 * (20260810-open-ended-recurring-trips). Null on `createTrip`'s failures or no dates; refuses the whole
 * series when its hull is in the yard on any week it would add, rather than leave a silent gap.
 */
export async function createTripSeries(db: DbExecutor, input: NewTripSeries) {
  const result = await createTripSeriesOrRefusal(db, input);
  return isSeriesBoatOutOfService(result) ? null : result;
}

/** {@link createTripSeries}, naming the hull-in-the-yard refusal rather than folding it into null. */
export async function createTripSeriesOrRefusal(db: DbExecutor, input: NewTripSeries) {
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
