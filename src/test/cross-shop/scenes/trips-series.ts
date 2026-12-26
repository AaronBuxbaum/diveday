import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { tripSeriesCrew, tripsWithDeleted } from "@/db/schema";
import { insertTripInstance, insertTripInstances, replaceTripDives } from "@/db/trips/trips-create";
import {
  createTripSeries,
  createTripSeriesOrRefusal,
  recordSeriesSkip,
} from "@/db/trips/trips-series";
import {
  applyDetailsToFutureSeries,
  cancelOffCadenceSeriesTrips,
  editSeriesCadence,
  setSeriesStandingCrew,
} from "@/db/trips/trips-series-edit";
import { getTripSeriesSummary } from "@/db/trips/trips-series-materialize";
import { listOffCadenceSeriesTrips } from "@/db/trips/trips-series-reads";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { weekdaySetFrom } from "@/lib/trips/recurrence";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { assignCrew, fromNow } from "./trips-rows";

const EVERY_WEEK = 1;

function newSeries(shopId: string, timeZone: string, boatId: string) {
  const startsAt = fromNow(24 * 9);
  const anchorDate = calendarDateInTimezone(startsAt, timeZone);
  return {
    shopId,
    title: "Swept series",
    capacity: 6,
    frequency: "weekly" as const,
    intervalWeeks: EVERY_WEEK,
    weekdays: weekdaySetFrom([new Date(`${anchorDate}T12:00:00Z`).getUTCDay()]),
    anchorDate,
    endsOn: shiftCalendarDate(anchorDate, 35),
    timeZone,
    boatId,
    template: { startsAt, endsAt: new Date(startsAt.getTime() + 4 * 3_600_000) },
  };
}

async function insertSeries(db: AppDb, a: ShopA) {
  const created = await createTripSeries(db, newSeries(a.shopId, a.shop.timezone, a.boatId));
  if (!created) throw new Error("no series");
  const [source, strayed] = created.trips;
  if (!source || !strayed) throw new Error("series has too few dates");
  return { series: created.series, source, strayed };
}

const seriesScene = scene(
  async (db, a) => {
    const made = await insertSeries(db, a);
    const date = made.strayed.seriesOccurrenceDate;
    if (!date) throw new Error("no occurrence date");
    await db
      .update(tripsWithDeleted)
      .set({ seriesOccurrenceDate: shiftCalendarDate(date, 1) })
      .where(eq(tripsWithDeleted.id, made.strayed.id));
    await assignCrew(db, a, made.source.id);
    await db
      .insert(tripSeriesCrew)
      .values({ shopId: a.shopId, seriesId: made.series.id, personId: a.staffId });
    await db
      .update(tripsWithDeleted)
      .set({ title: "Swept new title" })
      .where(eq(tripsWithDeleted.id, made.source.id));
    return made;
  },
  ({ shopId, shop, staffId }, { series, source }, a) => {
    const fresh = newSeries(shopId, shop.timezone, a.boatId);
    return [
      call(createTripSeries, fresh),
      call(createTripSeriesOrRefusal, fresh),
      call(recordSeriesSkip, {
        shopId,
        seriesId: series.id,
        seriesOccurrenceDate: series.anchorDate,
      }),
      call(getTripSeriesSummary, shopId, source.id, nowDate()),
      call(listOffCadenceSeriesTrips, shopId, series.id, nowDate()),
      call(cancelOffCadenceSeriesTrips, {
        shopId,
        seriesId: series.id,
        calledByPersonId: staffId,
        refunds: "queue",
      }),
      call(
        editSeriesCadence,
        shopId,
        series.id,
        {
          intervalWeeks: EVERY_WEEK,
          weekdays: series.weekdayMask,
          endsOn: shiftCalendarDate(series.anchorDate, 49),
        },
        nowDate(),
      ),
      call(setSeriesStandingCrew, {
        shopId,
        seriesId: series.id,
        sourceTripId: source.id,
        standing: true,
        actorPersonId: staffId,
      }),
      call(applyDetailsToFutureSeries, {
        shopId,
        seriesId: series.id,
        sourceTripId: source.id,
        actorPersonId: staffId,
      }),
    ];
  },
);

const instanceScene = scene(
  async (_db, a) => a.tripId,
  ({ shopId }, tripId, a) => {
    const startsAt = fromNow(24 * 12);
    const instance = {
      shopId,
      course: null,
      title: "Swept instance",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 3_600_000),
      capacity: 6,
      plannedDives: 1,
      boatId: a.boatId,
      drafts: [
        { diveNumber: 1, title: null, diveSiteId: null, description: null, travelMinutes: null },
      ],
    };
    return [
      call(replaceTripDives, shopId, tripId, instance.drafts),
      call(insertTripInstance, instance),
      call(insertTripInstances, [instance]),
    ];
  },
);

export const SERIES_SCENES: readonly Scene[] = [seriesScene, instanceScene];
