import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { crewSubject } from "@/db/boarding/roll-call-subject";
import {
  bookings,
  courses,
  peopleWithRemoved,
  tripRequirements,
  tripSeries,
  trips,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listDiveSites } from "@/db/sites/dive-sites";
import { createTripLens } from "@/features/trips/trip-lenses";
import { queryTimingLogger, withQueryStats } from "@/lib/platform/observability/query-timing";
import { EVERY_WEEKDAY, weekdaySetFrom } from "@/lib/trips/recurrence";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import {
  applyDetailsToFutureSeries,
  cancelFutureSeriesTrips,
  createTripSeries,
  deleteTrip,
  editTrip,
  getTripSeriesSummary,
  getTripWithBooked,
  listRunningPublicSeries,
  listStaff,
  listTripScheduleDays,
  moveTrip,
  rollAllSeriesForward,
  rollSeriesForward,
  setTripStatus,
} from "./trips";
import {
  at,
  MON,
  occurrenceDatesOf,
  ownerId,
  SAT,
  SUN,
  seriesInput,
  THU,
  TUE,
  WED,
} from "./trips-series.test-support";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("recurring trip series (in-memory PGlite)", () => {
  it("materializes a weekly run of identical, independent trips", async () => {
    const { db, shop } = ctx;

    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        description: "Weekly reef charter.",
        priceCents: 15_000,
        endsOn: "2030-09-21",
      }),
    );
    if (!result) throw new Error("series not created");
    expect(result.trips).toHaveLength(3);
    expect(result.series.weekdayMask).toBe(weekdaySetFrom([SAT]));
    expect(await occurrenceDatesOf(db, result.series.id)).toEqual([
      "2030-09-07",
      "2030-09-14",
      "2030-09-21",
    ]);

    const [firstInstance] = result.trips;
    if (!firstInstance) throw new Error("expected a first instance");

    for (const trip of result.trips) {
      expect(trip.seriesId).toBe(result.series.id);
      expect(trip.title).toBe("Saturday Two-Tank");
      expect(trip.capacity).toBe(12);
      expect(trip.priceCents).toBe(15_000);
      // Every instance departs at the same shop-local hour — 07:00 in New York.
      expect(trip.startsAt.toISOString().slice(11, 16)).toBe("11:00");
      // A readiness requirement row is materialized for each — never an accidental pass.
      const reqs = await db
        .select()
        .from(tripRequirements)
        .where(eq(tripRequirements.tripId, trip.id));
      expect(reqs).toHaveLength(1);
      // The same gates the one-at-a-time insert wrote: waiver on, and a
      // course-less day's Open Water baseline.
      expect(reqs[0]).toMatchObject({
        shopId: shop.id,
        requiresWaiver: true,
        minimumCertificationLevel: "open_water",
        requiredSpecialties: [],
        requiresNitrox: false,
        requiresPayment: false,
      });
    }

    const summary = await getTripSeriesSummary(db, shop.id, firstInstance.id);
    expect(summary?.intervalWeeks).toBe(1);
    expect(summary?.scheduledCount).toBe(3);
    expect(summary?.endsOn).toBe("2030-09-21");
  });

  it("materializes a private charter series, keeping all occurrences private", async () => {
    const { db, shop } = ctx;

    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        isPrivate: true,
        endsOn: "2030-09-21",
      }),
    );
    if (!result) throw new Error("series not created");
    expect(result.trips).toHaveLength(3);
    for (const trip of result.trips) {
      expect(trip.isPrivate).toBe(true);
    }
  });

  it("puts a run on more than one weekday a week — Monday and Thursday is one series", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Mon & Thu shore dive",
        anchorDate: "2030-09-02", // a Monday
        weekdays: weekdaySetFrom([MON, THU]),
        endsOn: "2030-09-12",
        template: {
          startsAt: at("2030-09-02T22:00:00.000Z"),
          endsAt: at("2030-09-03T00:00:00.000Z"),
        },
      }),
    );
    if (!result) throw new Error("series not created");
    expect(await occurrenceDatesOf(db, result.series.id)).toEqual([
      "2030-09-02",
      "2030-09-05",
      "2030-09-09",
      "2030-09-12",
    ]);
  });

  it("runs daily when every weekday is selected", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Daily morning two-tank",
        weekdays: EVERY_WEEKDAY,
        endsOn: "2030-09-13",
      }),
    );
    if (!result) throw new Error("series not created");
    expect(result.trips).toHaveLength(7);
  });

  it("has no limit: an open-ended run fills the horizon and keeps going", async () => {
    const { db, shop } = ctx;
    // The old model capped a series at 26 dates. A daily run across the
    // horizon is already four times that, and it does not stop there.
    const result = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, weekdays: EVERY_WEEKDAY, endsOn: null }),
    );
    if (!result) throw new Error("series not created");
    expect(result.trips.length).toBeGreaterThan(100);

    // Rolling from a date inside the run adds the dates that have come into
    // range and nothing else.
    const latestStart = async () =>
      Math.max(
        ...(await db.select().from(trips).where(eq(trips.seriesId, result.series.id))).map((trip) =>
          trip.startsAt.getTime(),
        ),
      );
    const latestBefore = await latestStart();
    const rolled = await rollSeriesForward(
      db,
      shop.id,
      result.series.id,
      at("2030-10-07T12:00:00.000Z"),
    );
    expect(rolled?.created).toBe(30);
    expect(await latestStart()).toBeGreaterThan(latestBefore);
  });

  /**
   * **A repeating departure keeps the shop's trip tag**.
   *
   * `lens_id` was dropped on both of a series' write paths — the seed instance
   * `createTripSeries` inserts, and every occurrence `materializeWindow` rolls
   * forward. `NewTripSeries` carries it and the schedule board passes it, so a
   * shop setting a trip tag on a repeating Saturday typed a word that was
   * silently discarded on the very first instance and on all of them after.
   *
   * It is not only a staff-facing loss: the public lens rail narrows in SQL on
   * `trips.lens_id`, so those departures were missing from the list a diver
   * reaches by tapping the shop's own word.
   */
  it("carries the shop's trip tag onto the seed instance and every roll", async () => {
    const { db, shop } = ctx;
    const lens = await createTripLens(db, shop.id, "After dark");
    if (!lens) throw new Error("lens not created");

    const result = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, lensId: lens.id, weekdays: EVERY_WEEKDAY, endsOn: null }),
    );
    if (!result) throw new Error("series not created");

    // The seed instance, which was the one a staffer saw immediately.
    const [seed] = result.trips;
    expect(seed?.lensId).toBe(lens.id);
    // And every occurrence materialized with it.
    expect(result.trips.every((trip) => trip.lensId === lens.id)).toBe(true);

    // Then the nightly horizon roll, which is the path that would have kept
    // producing wordless departures forever.
    const rolled = await rollSeriesForward(
      db,
      shop.id,
      result.series.id,
      at("2030-10-07T12:00:00.000Z"),
    );
    expect(rolled?.created).toBeGreaterThan(0);
    const materialized = await db
      .select({ lensId: trips.lensId })
      .from(trips)
      .where(eq(trips.seriesId, result.series.id));
    expect(materialized.every((trip) => trip.lensId === lens.id)).toBe(true);
  });

  it("leaves a series with no kind of day without one", async () => {
    // The inverse, so the fix above cannot be a blanket write.
    const { db, shop } = ctx;
    const result = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, endsOn: "2030-09-21" }),
    );
    if (!result) throw new Error("series not created");
    expect(result.trips.every((trip) => trip.lensId === null)).toBe(true);
  });

  it("rolling twice over the same window changes nothing the second time", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");
    const now = at("2030-10-07T12:00:00.000Z");
    const first = await rollSeriesForward(db, shop.id, result.series.id, now);
    const second = await rollSeriesForward(db, shop.id, result.series.id, now);
    expect(first?.created).toBeGreaterThan(0);
    expect(second?.created).toBe(0);
  });

  it("never puts a deleted date back on the board", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");
    const [, second] = result.trips;
    if (!second) throw new Error("expected a second instance");
    const removedDate = second.seriesOccurrenceDate;

    expect(await deleteTrip(db, shop.id, second.id)).toEqual({ ok: true });
    expect(await occurrenceDatesOf(db, result.series.id)).not.toContain(removedDate);

    // The roll re-proposes every cadence date in its window, including this
    // one — the skip ledger is the only thing keeping it off the board.
    await rollSeriesForward(db, shop.id, result.series.id, at("2030-09-07T12:00:00.000Z"));
    expect(await occurrenceDatesOf(db, result.series.id)).not.toContain(removedDate);
  });

  it("never re-creates a date staff moved somewhere else", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");
    const [, second] = result.trips;
    if (!second) throw new Error("expected a second instance");

    // Slide the second Saturday to the Sunday after it. Its cadence slot moves
    // with it, so the roll must not read that Saturday as an empty slot.
    const moved = await moveTrip(db, shop.id, second.id, at("2030-09-15T11:00:00.000Z"));
    expect(moved.ok).toBe(true);
    const before = await occurrenceDatesOf(db, result.series.id);
    await rollSeriesForward(db, shop.id, result.series.id, at("2030-09-07T12:00:00.000Z"));
    expect(await occurrenceDatesOf(db, result.series.id)).toEqual(before);
  });

  it("edits and cancels one instance without touching its siblings", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Weeknight Shore Dive",
        capacity: 8,
        plannedDives: 1,
        endsOn: "2030-09-14",
      }),
    );
    if (!result) throw new Error("series not created");
    const [first, second] = result.trips;
    if (!first || !second) throw new Error("expected two instances");

    await editTrip(db, shop.id, first.id, {
      title: "Weeknight Shore Dive — Full Moon",
      startsAt: first.startsAt,
      endsAt: first.endsAt,
      capacity: 20,
      plannedDives: first.plannedDives,
    });
    await setTripStatus(db, { shopId: shop.id, tripId: first.id, status: "cancelled" });

    const editedFirst = await getTripWithBooked(db, shop.id, first.id);
    const untouchedSecond = await getTripWithBooked(db, shop.id, second.id);
    expect(editedFirst?.title).toBe("Weeknight Shore Dive — Full Moon");
    expect(editedFirst?.capacity).toBe(20);
    expect(untouchedSecond?.title).toBe("Weeknight Shore Dive");
    expect(untouchedSecond?.capacity).toBe(8);

    const summary = await getTripSeriesSummary(db, shop.id, second.id);
    expect(summary?.scheduledCount).toBe(1);
  });

  it("applies one date's details across the future series, skipping over-booked dates", async () => {
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Sunday Reef",
        priceCents: 15_000,
        anchorDate: "2030-09-01", // a Sunday
        weekdays: weekdaySetFrom([SUN]),
        endsOn: "2030-09-15",
        template: {
          startsAt: at("2030-09-01T11:00:00.000Z"),
          endsAt: at("2030-09-01T15:00:00.000Z"),
        },
      }),
    );
    if (!result) throw new Error("series not created");
    const [source, crowded, untouched] = result.trips;
    if (!source || !crowded || !untouched) throw new Error("expected three instances");

    // Two real bookings land on the middle date so a shrink below its head-count is refused.
    const [p1, p2] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(2);
    if (!p1 || !p2) throw new Error("seed people missing");
    await db.insert(bookings).values([
      { bookedAs: "diver", shopId: shop.id, tripId: crowded.id, personId: p1.id },
      { bookedAs: "diver", shopId: shop.id, tripId: crowded.id, personId: p2.id },
    ]);

    await editTrip(db, shop.id, source.id, {
      title: "Sunday Reef — Deep Edition",
      startsAt: source.startsAt,
      endsAt: source.endsAt,
      capacity: 1,
      plannedDives: source.plannedDives,
      priceCents: 22_000,
    });

    const applied = await applyDetailsToFutureSeries(db, {
      shopId: shop.id,
      seriesId: result.series.id,
      sourceTripId: source.id,
      now,
    });
    expect(applied).toEqual({ updated: 1, skipped: 1 });

    const changed = await getTripWithBooked(db, shop.id, untouched.id);
    expect(changed?.title).toBe("Sunday Reef — Deep Edition");
    expect(changed?.capacity).toBe(1);
    expect(changed?.priceCents).toBe(22_000);
    // Its own date is untouched — only the template travels, never the schedule.
    expect(changed?.startsAt.toISOString()).toBe("2030-09-15T11:00:00.000Z");

    const skipped = await getTripWithBooked(db, shop.id, crowded.id);
    expect(skipped?.title).toBe("Sunday Reef");
    expect(skipped?.capacity).toBe(12);
  });

  it("bumps the calendar revision only on the siblings whose dive sites actually moved", async () => {
    // `trips.revision` ships as RFC 5545 SEQUENCE, so a bulk apply
    // that bumped every instance would re-alert every diver on a date whose day
    // did not change at all.
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Wednesday Reef",
        anchorDate: "2030-09-04",
        weekdays: weekdaySetFrom([WED]),
        endsOn: "2030-09-18",
        template: {
          startsAt: at("2030-09-04T11:00:00.000Z"),
          endsAt: at("2030-09-04T15:00:00.000Z"),
        },
      }),
    );
    if (!result) throw new Error("series not created");
    const [source, alreadyThere, stillElsewhere] = result.trips;
    if (!source || !alreadyThere || !stillElsewhere) throw new Error("expected three instances");

    const [siteOne, siteTwo] = await listDiveSites(db, shop.id);
    if (!siteOne || !siteTwo) throw new Error("seeded shop needs two dive sites");
    const plan = {
      capacity: source.capacity,
      plannedDives: source.plannedDives,
      dives: [{ diveSiteId: siteOne.id }, { diveSiteId: siteTwo.id }],
    };

    await editTrip(db, shop.id, source.id, {
      title: source.title,
      startsAt: source.startsAt,
      endsAt: source.endsAt,
      ...plan,
    });
    // One sibling is already running exactly these sites, so the apply changes
    // nothing about its day.
    await editTrip(db, shop.id, alreadyThere.id, {
      title: alreadyThere.title,
      startsAt: alreadyThere.startsAt,
      endsAt: alreadyThere.endsAt,
      ...plan,
    });
    const settled = await getTripWithBooked(db, shop.id, alreadyThere.id);
    expect(settled?.revision).toBe(1);

    const applied = await applyDetailsToFutureSeries(db, {
      shopId: shop.id,
      seriesId: result.series.id,
      sourceTripId: source.id,
      now,
    });
    expect(applied).toEqual({ updated: 2, skipped: 0 });

    expect((await getTripWithBooked(db, shop.id, alreadyThere.id))?.revision).toBe(1);
    expect((await getTripWithBooked(db, shop.id, stillElsewhere.id))?.revision).toBe(1);
  });

  it("skips a sibling whose recorded roll call would be orphaned by the new dive count", async () => {
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Monday Wreck",
        capacity: 10,
        anchorDate: "2030-09-02",
        weekdays: weekdaySetFrom([MON]),
        endsOn: "2030-09-09",
        template: {
          startsAt: at("2030-09-02T11:00:00.000Z"),
          endsAt: at("2030-09-02T15:00:00.000Z"),
        },
      }),
    );
    if (!result) throw new Error("series not created");
    const [source, sailed] = result.trips;
    if (!source || !sailed) throw new Error("expected two instances");

    const [p1] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    const [staff] = await listStaff(db, shop.id);
    if (!p1 || !staff) throw new Error("seed people/staff missing");
    const [booked] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId: sailed.id, personId: p1.id })
      .returning();
    if (!booked) throw new Error("booking insert failed");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: sailed.id,
      bookingId: booked.id,
      recordedByPersonId: staff.person.id,
      status: "boarded",
      checkpoint: "after_dive_2",
      occurredAt: now,
    });

    await editTrip(db, shop.id, source.id, {
      title: source.title,
      startsAt: source.startsAt,
      endsAt: source.endsAt,
      capacity: source.capacity,
      plannedDives: 1,
    });

    const applied = await applyDetailsToFutureSeries(db, {
      shopId: shop.id,
      seriesId: result.series.id,
      sourceTripId: source.id,
      now,
    });
    expect(applied).toEqual({ updated: 0, skipped: 1 });

    const untouched = await getTripWithBooked(db, shop.id, sailed.id);
    expect(untouched?.plannedDives).toBe(2);
  });

  it("skips a sibling whose only after-dive history is a crew roll call", async () => {
    // The series floor reads crew results too.
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Tuesday Wall",
        capacity: 10,
        anchorDate: "2030-09-03",
        weekdays: weekdaySetFrom([TUE]),
        endsOn: "2030-09-10",
        template: {
          startsAt: at("2030-09-03T11:00:00.000Z"),
          endsAt: at("2030-09-03T15:00:00.000Z"),
        },
      }),
    );
    if (!result) throw new Error("series not created");
    const [source, sailed] = result.trips;
    if (!source || !sailed) throw new Error("expected two instances");
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("seed staff missing");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: sailed.id,
      ...crewSubject(staff.person.id),
      recordedByPersonId: staff.person.id,
      status: "boarded",
      checkpoint: "after_dive_2",
      occurredAt: now,
    });

    await editTrip(db, shop.id, source.id, {
      title: source.title,
      startsAt: source.startsAt,
      endsAt: source.endsAt,
      capacity: source.capacity,
      plannedDives: 1,
    });

    const applied = await applyDetailsToFutureSeries(db, {
      shopId: shop.id,
      seriesId: result.series.id,
      sourceTripId: source.id,
      now,
    });
    expect(applied).toEqual({ updated: 0, skipped: 1 });
    expect((await getTripWithBooked(db, shop.id, sailed.id))?.plannedDives).toBe(2);
  });

  it("cancels every upcoming date at once, leaves past dates alone, and stops the repeat", async () => {
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const result = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Friday Night Dive",
        capacity: 8,
        plannedDives: 1,
        anchorDate: "2030-08-03", // a Saturday, before `now`
        endsOn: "2030-08-31",
        template: {
          startsAt: at("2030-08-03T22:00:00.000Z"),
          endsAt: at("2030-08-04T00:00:00.000Z"),
        },
      }),
    );
    if (!result) throw new Error("series not created");
    const [past, , upcoming] = result.trips;
    if (!past || !upcoming) throw new Error("expected instances");

    const cancelled = await cancelFutureSeriesTrips(db, {
      shopId: shop.id,
      seriesId: result.series.id,
      calledByPersonId: await ownerId(db, shop.id),
      now,
      provider: fakeEmail().provider,
    });
    expect(cancelled).toMatchObject({ cancelled: 3, skipped: 0, divers: 0 });
    expect(cancelled?.tripIds).toHaveLength(3);

    expect((await getTripWithBooked(db, shop.id, past.id))?.status).toBe("scheduled");
    const summary = await getTripSeriesSummary(db, shop.id, upcoming.id, now);
    expect(summary?.futureScheduledCount).toBe(0);

    // …and the run is closed, so the nightly roll cannot re-fill what staff
    // just cleared. Without this, cancelling would undo itself by morning.
    const before = await occurrenceDatesOf(db, result.series.id);
    await rollAllSeriesForward(db, now);
    expect(await occurrenceDatesOf(db, result.series.id)).toEqual(before);
  });

  it("leaves a deploy-window series inert instead of failing the sweep every night", async () => {
    const { db, shop } = ctx;
    const result = await createTripSeries(db, seriesInput({ shopId: shop.id }));
    if (!result) throw new Error("series not created");
    // Exactly what the release *before* the cadence columns writes: a row on
    // their inert defaults. It can never generate, so the nightly pass must not
    // keep reporting it as a failure — that is a permanently red monitor for a
    // row nothing is wrong with.
    await db
      .update(tripSeries)
      .set({ weekdayMask: 0, anchorDate: "" })
      .where(eq(tripSeries.id, result.series.id));

    const sweep = await rollAllSeriesForward(db, at("2030-10-07T12:00:00.000Z"));
    expect(sweep.failures).toBe(0);
    expect(sweep.seriesConsidered).toBe(0);
  });

  it("rolls least-recently-rolled first, so no run can be starved by another", async () => {
    const { db, shop } = ctx;
    const now = at("2030-10-07T12:00:00.000Z");
    const first = await createTripSeries(db, seriesInput({ shopId: shop.id, title: "First" }));
    const second = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, title: "Second", anchorDate: "2030-09-01" }),
    );
    if (!first || !second) throw new Error("series not created");

    // The older run has already been rolled tonight; the newer one never has.
    await db
      .update(tripSeries)
      .set({ lastRolledAt: now })
      .where(eq(tripSeries.id, first.series.id));
    await rollAllSeriesForward(db, now);

    // Both carry a stamp afterwards — the sweep records every attempt, which is
    // what stops a failing run holding the front of the queue forever.
    const rows = await db
      .select({ id: tripSeries.id, lastRolledAt: tripSeries.lastRolledAt })
      .from(tripSeries)
      .where(eq(tripSeries.shopId, shop.id));
    expect(rows.every((row) => row.lastRolledAt !== null)).toBe(true);
  });

  it("rejects a series with an invalid dive count", async () => {
    const { db, shop } = ctx;
    for (const plannedDives of [9, 5]) {
      expect(await createTripSeries(db, seriesInput({ shopId: shop.id, plannedDives }))).toBeNull();
    }
  });

  it("rejects a cadence that names no weekday at all", async () => {
    const { db, shop } = ctx;
    // The refusal that matters: an empty set would create a series row with no
    // dates and no complaint.
    expect(await createTripSeries(db, seriesInput({ shopId: shop.id, weekdays: 0 }))).toBeNull();
  });

  it("gives every occurrence of a multi-day series its own meeting days", async () => {
    const { db, shop } = ctx;
    const created = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Weekend course",
        capacity: 6,
        anchorDate: "2030-10-05", // a Saturday
        endsOn: "2030-10-12",
        template: {
          startsAt: at("2030-10-05T12:00:00.000Z"),
          endsAt: at("2030-10-06T16:00:00.000Z"),
          scheduleDays: [
            {
              dayNumber: 1,
              startsAt: at("2030-10-05T12:00:00.000Z"),
              endsAt: at("2030-10-05T16:00:00.000Z"),
            },
            {
              dayNumber: 2,
              startsAt: at("2030-10-06T12:00:00.000Z"),
              endsAt: at("2030-10-06T16:00:00.000Z"),
            },
          ],
        },
      }),
    );
    if (!created) throw new Error("series not created");
    expect(created.trips).toHaveLength(2);

    const weekStarts = [];
    for (const instance of created.trips) {
      const days = await listTripScheduleDays(db, shop.id, instance.id);
      expect(days).toHaveLength(2);
      weekStarts.push(days.map((day) => day.startsAt.toISOString()));
    }
    // Each week's second day belongs to that week, not to the first occurrence's.
    expect(weekStarts).toEqual([
      ["2030-10-05T12:00:00.000Z", "2030-10-06T12:00:00.000Z"],
      ["2030-10-12T12:00:00.000Z", "2030-10-13T12:00:00.000Z"],
    ]);
  });

  it("holds the shop's published hour across a daylight-saving change", async () => {
    const { db, shop } = ctx;
    // US DST ends 2030-11-03. A 07:00 New York departure is 11:00Z before it
    // and 12:00Z after — the *instant* moves so the clock on the wall doesn't.
    const created = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        anchorDate: "2030-10-26", // a Saturday
        endsOn: "2030-11-09",
        template: {
          startsAt: at("2030-10-26T11:00:00.000Z"),
          endsAt: at("2030-10-26T15:00:00.000Z"),
        },
      }),
    );
    if (!created) throw new Error("series not created");
    expect(created.trips.map((trip) => trip.startsAt.toISOString())).toEqual([
      "2030-10-26T11:00:00.000Z",
      "2030-11-02T11:00:00.000Z",
      "2030-11-09T12:00:00.000Z",
    ]);
  });
});

describe("what keeps running past the public board's last month (2026-10-12)", () => {
  // Review 3a: the board's promise matches the nightly roll's own test of a
  // run that will generate — never one the roll skips or fails every night.
  it("never names a run the nightly roll cannot extend", async () => {
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const [course] = await db
      .select({ id: courses.id })
      .from(courses)
      .where(and(eq(courses.shopId, shop.id), eq(courses.isActive, true)))
      .limit(1);
    if (!course) throw new Error("seeded shop has no active course");
    const courseRun = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, title: "Weekly Open Water", courseId: course.id }),
    );
    const unanchored = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Sunday Drift",
        weekdays: weekdaySetFrom([SUN]),
        anchorDate: "2030-09-08",
        template: {
          startsAt: at("2030-09-08T11:00:00.000Z"),
          endsAt: at("2030-09-08T15:00:00.000Z"),
        },
      }),
    );
    if (!courseRun || !unanchored) throw new Error("series not created");
    // The course is archived: the roll refuses to guess its cert gate.
    await db.update(courses).set({ isActive: false }).where(eq(courses.id, course.id));
    // A run on its inert pre-cadence default, which the sweep never considers.
    await db
      .update(tripSeries)
      .set({ anchorDate: "" })
      .where(eq(tripSeries.id, unanchored.series.id));
    expect(await listRunningPublicSeries(db, shop.id, now)).toEqual([]);
  });

  it("names open-ended public runs, never a finite, private or cancelled one", async () => {
    const { db, shop } = ctx;
    const now = at("2030-08-15T00:00:00.000Z");
    const open = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, title: "Saturday Two-Tank", endsOn: null }),
    );
    const finite = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, title: "Autumn Wrecks", endsOn: "2030-10-26" }),
    );
    const privateRun = await createTripSeries(
      db,
      seriesInput({ shopId: shop.id, title: "Club Charter", endsOn: null, isPrivate: true }),
    );
    const called = await createTripSeries(
      db,
      seriesInput({
        shopId: shop.id,
        title: "Monday Night",
        endsOn: null,
        anchorDate: "2030-09-02",
        weekdays: weekdaySetFrom([MON]),
        template: {
          startsAt: at("2030-09-02T23:00:00.000Z"),
          endsAt: at("2030-09-03T01:00:00.000Z"),
        },
      }),
    );
    if (!open || !finite || !privateRun || !called) throw new Error("series not created");
    // Every date of this one is cancelled, but the run itself was never stopped.
    for (const trip of called.trips)
      await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled", now });

    const running = await listRunningPublicSeries(db, shop.id, now);
    expect(running).toEqual([
      { title: "Saturday Two-Tank", intervalWeeks: 1, weekdayMask: weekdaySetFrom([SAT]) },
    ]);
    // Another shop's reader sees none of it.
    expect(await listRunningPublicSeries(db, "00000000-0000-4000-8000-000000000000", now)).toEqual(
      [],
    );
  });
});

/**
 * **A daily run over the horizon is written in batches, not one departure at
 * a time**. Each departure used to be its
 * own chain of four inserts, so the schedule builder's "repeat daily" waited
 * on about 480 statements in a row; the nightly roll did the same per run.
 */
describe("what materializing a run sends", () => {
  it("writes 120 daily departures in a bounded number of statements", async () => {
    const { db: plain, shop } = await seededShopContext();
    const db = drizzle({
      client: plain.$client as PGlite,
      logger: queryTimingLogger,
    }) satisfies typeof plain;
    const { result, stats } = await withQueryStats(() =>
      createTripSeries(
        db,
        seriesInput({
          shopId: shop.id,
          weekdays: EVERY_WEEKDAY,
          anchorDate: "2030-09-07",
          endsOn: "2031-01-04",
        }),
      ),
    );
    if (!result) throw new Error("series not created");
    expect(result.trips).toHaveLength(120);
    // Every one still gets its dives, its day and its requirement row.
    expect(await listTripScheduleDays(plain, shop.id, result.trips.at(-1)?.id ?? "")).toHaveLength(
      1,
    );
    expect(stats.queries).toBeLessThanOrEqual(MATERIALIZE_CEILING);
  });
});

// Measured: 489 statements one departure at a time, 17 batched.
const MATERIALIZE_CEILING = 17;
