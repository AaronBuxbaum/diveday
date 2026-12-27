import { and, asc, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { shops, tripAssignments, tripSeriesCrew, trips } from "@/db/schema";
import { weekdaySetFrom } from "@/lib/trips/recurrence";
import { unseededTestDb } from "@/test/db";
import { fakeCheckout, fakeEmail } from "@/test/fakes";
import { countQueries } from "@/test/query-count";
import { withRacingStatement } from "@/test/racing-statement";
import { insertShop, insertStaff, insertTrip } from "@/test/rows";
import { createTripSeries, setTripCrew } from "./trips";
import {
  applyDetailsToFutureSeries,
  cancelFutureSeriesTrips,
  setSeriesStandingCrew,
} from "./trips-series-edit";

const NOW = new Date("2030-09-01T12:00:00Z");

async function saturdays() {
  const db = await unseededTestDb();
  const shop = await insertShop(db, {
    name: "Rolling Reef",
    slug: "rolling-reef",
    timezone: "UTC",
  });
  await db.update(shops).set({ crewScheduleEnabled: false }).where(eq(shops.id, shop.id));
  const made = await createTripSeries(db, {
    shopId: shop.id,
    title: "Saturday",
    capacity: 8,
    plannedDives: 2,
    frequency: "weekly",
    intervalWeeks: 8,
    weekdays: weekdaySetFrom([6]),
    anchorDate: "2030-09-07",
    endsOn: null,
    timeZone: shop.timezone,
    template: {
      startsAt: new Date("2030-09-07T12:00:00Z"),
      endsAt: new Date("2030-09-07T16:00:00Z"),
    },
  });
  const [first, second, third] = made?.trips ?? [];
  if (!made || !first || !second || !third) throw new Error("series missing");
  const owner = await insertStaff(db, shop.id, ["owner"]);
  return {
    db,
    shopId: shop.id,
    seriesId: made.series.id,
    ownerId: owner.id,
    first,
    second,
    third,
  };
}

const locksTaken = (statements: readonly string[]) =>
  statements.filter((sent) => / for (share|update|no key update)/.test(sent));
const holdsTheRun = / for no key update of "trip_series"$/;

describe("a run's bulk edits beside a roll that is adding dates", () => {
  it("calls off a date the roll added just before the run was stopped", async () => {
    const run = await saturdays();
    const rolled = withRacingStatement(run.db, /^update "trip_series" set "ends_on"/, (on) =>
      insertTrip(on, run.shopId, {
        title: "Rolled",
        startsAt: new Date("2031-02-22T13:00:00Z"),
        seriesId: run.seriesId,
        seriesOccurrenceDate: "2031-02-22",
      }),
    );
    expect(
      await cancelFutureSeriesTrips(rolled, {
        shopId: run.shopId,
        seriesId: run.seriesId,
        calledByPersonId: run.ownerId,
        now: NOW,
        provider: fakeEmail().provider,
        checkout: fakeCheckout(),
      }),
    ).toMatchObject({ cancelled: 4, skipped: 0 });
  });

  it("holds the run before it reads the date it copies", async () => {
    const run = await saturdays();
    const log = countQueries(run.db);
    await applyDetailsToFutureSeries(log.db, {
      shopId: run.shopId,
      seriesId: run.seriesId,
      sourceTripId: run.first.id,
      now: NOW,
    });
    expect(locksTaken(log.statements)[0]).toMatch(holdsTheRun);
    expect(log.statements.findIndex((sent) => holdsTheRun.test(sent))).toBeLessThan(
      log.statements.findIndex((sent) => sent.includes('from "live_trips"')),
    );
  });

  it("stops handing out a standing crew once another one is saved", async () => {
    const run = await saturdays();
    const captain = await insertStaff(run.db, run.shopId, ["captain"], { account: null });
    const mate = await insertStaff(run.db, run.shopId, ["captain"], { account: null });
    await setTripCrew(run.db, run.shopId, run.first.id, [captain.id]);
    const replaced = withRacingStatement(
      run.db,
      /from "trip_series_crew"/,
      (on) =>
        on
          .update(tripSeriesCrew)
          .set({ personId: mate.id })
          .where(eq(tripSeriesCrew.seriesId, run.seriesId)),
      3,
    );
    const log = countQueries(run.db);
    const stand = (db: typeof run.db) =>
      setSeriesStandingCrew(db, {
        shopId: run.shopId,
        seriesId: run.seriesId,
        sourceTripId: run.first.id,
        standing: true,
        actorPersonId: run.ownerId,
        now: NOW,
      });
    expect(await stand(replaced)).toEqual({ updated: 1, skipped: 1 });
    const crewed = await run.db
      .select({ tripId: tripAssignments.tripId })
      .from(tripAssignments)
      .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
      .where(and(eq(trips.seriesId, run.seriesId), ne(trips.id, run.first.id)))
      .orderBy(asc(trips.startsAt));
    expect(crewed).toEqual([{ tripId: run.second.id }]);
    await stand(log.db);
    expect(locksTaken(log.statements)[0]).toMatch(holdsTheRun);
  });
});
