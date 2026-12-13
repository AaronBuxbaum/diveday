import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { calendarDateWeekday } from "@/lib/time/calendar-date";
import { weekdaySetFrom } from "@/lib/trips/recurrence";
import { fileScopedShopContext } from "@/test/db";
import {
  createTripSeries,
  editSeriesCadence,
  getTripSeriesById,
  listOffCadenceSeriesTrips,
  rollSeriesForward,
  setSeriesRepeat,
} from "./trips";
import { at, occurrenceDatesOf, SAT, seriesInput, WED } from "./trips-series.test-support";

const ctx = fileScopedShopContext();

describe("recurring trip series (in-memory PGlite)", () => {
  it("stops and restarts a repeat without disturbing the dates already on the board", async () => {
    const { db, shop } = ctx;
    const now = at("2030-09-07T12:00:00.000Z");
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");

    const stopped = await setSeriesRepeat(db, shop.id, result.series.id, false, now);
    expect(stopped).toEqual({ created: 0, inTheYard: [] });
    const afterStop = await occurrenceDatesOf(db, result.series.id);
    expect(afterStop.length).toBeGreaterThan(0);
    expect((await getTripSeriesById(db, shop.id, result.series.id))?.endsOn).toBe("2030-09-07");

    // A stopped run generates nothing, however far the clock moves.
    await rollSeriesForward(db, shop.id, result.series.id, at("2030-11-07T12:00:00.000Z"));
    expect(await occurrenceDatesOf(db, result.series.id)).toEqual(afterStop);

    // Starting again re-opens it and refills the horizon in the same call.
    const restarted = await setSeriesRepeat(
      db,
      shop.id,
      result.series.id,
      true,
      at("2030-11-07T12:00:00.000Z"),
    );
    expect(restarted?.created).toBeGreaterThan(0);
    expect((await getTripSeriesById(db, shop.id, result.series.id))?.endsOn).toBeNull();
    expect((await occurrenceDatesOf(db, result.series.id)).length).toBeGreaterThan(
      afterStop.length,
    );
  });

  it("widens a cadence in place: a second weekday appears on the board", async () => {
    const { db, shop } = ctx;
    const now = at("2030-09-07T12:00:00.000Z");
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");
    const before = await occurrenceDatesOf(db, result.series.id);

    const updated = await editSeriesCadence(
      db,
      shop.id,
      result.series.id,
      { intervalWeeks: 1, weekdays: weekdaySetFrom([WED, SAT]), endsOn: null },
      now,
    );
    expect(updated?.created).toBeGreaterThan(0);
    // Nothing is orphaned by adding a day, so there is nothing to ask about.
    expect(updated?.offCadence).toBe(0);
    const after = await occurrenceDatesOf(db, result.series.id);
    expect(after.length).toBeGreaterThan(before.length);
    // Every Saturday that was there is still there, and Wednesdays joined it.
    expect(after).toEqual(expect.arrayContaining(before));
  });

  it("narrowing a cadence cancels nothing — it reports what no longer fits", async () => {
    const { db, shop } = ctx;
    const now = at("2030-09-07T12:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, weekdays: weekdaySetFrom([WED, SAT]) }),
    );
    if (!result) throw new Error("series not created");
    const before = await occurrenceDatesOf(db, result.series.id);

    // Drop Wednesday. The Wednesdays already on the board are ordinary trips.
    const updated = await editSeriesCadence(
      db,
      shop.id,
      result.series.id,
      { intervalWeeks: 1, weekdays: weekdaySetFrom([SAT]), endsOn: null },
      now,
    );
    expect(updated?.offCadence).toBeGreaterThan(0);
    // The whole point: saving a narrower cadence took nothing off the board.
    expect(await occurrenceDatesOf(db, result.series.id)).toEqual(before);
    const stale = await listOffCadenceSeriesTrips(db, shop.id, result.series.id, now);
    expect(stale.every((trip) => calendarDateWeekday(trip.occurrenceDate) === WED)).toBe(true);
  });

  it("reports how many of the orphaned dates carry divers before anything is canceled", async () => {
    const { db, shop } = ctx;
    const now = at("2030-09-07T12:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, weekdays: weekdaySetFrom([WED, SAT]) }),
    );
    if (!result) throw new Error("series not created");
    const wednesday = result.trips.find(
      (trip) => trip.seriesOccurrenceDate && calendarDateWeekday(trip.seriesOccurrenceDate) === WED,
    );
    if (!wednesday) throw new Error("expected a Wednesday instance");
    const [diver] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!diver) throw new Error("seed people missing");
    await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId: wednesday.id, personId: diver.id });

    await editSeriesCadence(
      db,
      shop.id,
      result.series.id,
      { intervalWeeks: 1, weekdays: weekdaySetFrom([SAT]), endsOn: null },
      now,
    );
    const stale = await listOffCadenceSeriesTrips(db, shop.id, result.series.id, now);
    const booked = stale.find((trip) => trip.id === wednesday.id);
    // The head count is the whole reason this is an offer and not a side effect.
    expect(booked?.booked).toBe(1);
  });

  it("keeps the phase when the interval changes — the anchor never moves", async () => {
    const { db, shop } = ctx;
    const now = at("2030-09-07T12:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, endsOn: "2030-10-19" }),
    );
    if (!result) throw new Error("series not created");

    await editSeriesCadence(
      db,
      shop.id,
      result.series.id,
      { intervalWeeks: 2, weekdays: weekdaySetFrom([SAT]), endsOn: "2030-10-19" },
      now,
    );
    // Fortnightly *from the anchor's own week*, not from the day of the edit:
    // the surviving dates are the anchor and every second Saturday after it.
    const stale = await listOffCadenceSeriesTrips(db, shop.id, result.series.id, now);
    const staleDates = stale.map((trip) => trip.occurrenceDate);
    expect(staleDates).toEqual(["2030-09-14", "2030-09-28", "2030-10-12"]);
  });

  it("refuses a cadence edit that would leave the run unable to generate", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");
    expect(
      await editSeriesCadence(db, shop.id, result.series.id, {
        intervalWeeks: 1,
        weekdays: 0,
        endsOn: null,
      }),
    ).toBeNull();
    // And the stored cadence is untouched, so the board still matches its own
    // description.
    expect((await getTripSeriesById(db, shop.id, result.series.id))?.weekdayMask).toBe(
      weekdaySetFrom([SAT]),
    );
  });
});
