import { and, eq, gt } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { boats, tripSeriesCrew, trips } from "@/db/schema";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { weekdaySetFrom } from "@/lib/trips/recurrence";
import { unseededTestDb } from "@/test/db";
import { countQueries } from "@/test/query-count";
import { withRacingStatement } from "@/test/racing-statement";
import { insertShop, insertStaff } from "@/test/rows";
import { createTripSeries, rollSeriesForward } from "./trips";

const LATER = new Date("2031-02-01T12:00:00Z");

async function saturdays() {
  const db = await unseededTestDb();
  const shop = await insertShop(db, {
    name: "Rolling Reef",
    slug: "rolling-reef",
    timezone: "UTC",
  });
  const boat = await createBoat(db, { shopId: shop.id, name: "Rolling", capacity: 12 });
  const made = await createTripSeries(db, {
    shopId: shop.id,
    title: "Saturday",
    capacity: 8,
    plannedDives: 2,
    frequency: "weekly",
    intervalWeeks: 1,
    weekdays: weekdaySetFrom([6]),
    anchorDate: "2030-09-07",
    endsOn: null,
    timeZone: shop.timezone,
    boatId: boat.id,
    template: {
      startsAt: new Date("2030-09-07T12:00:00Z"),
      endsAt: new Date("2030-09-07T16:00:00Z"),
    },
  });
  const last = made?.trips.at(-1);
  if (!made || !last) throw new Error("series missing");
  return { db, shop, boat, series: made.series, last };
}

describe("rollSeriesForward beside another write", () => {
  it("starts new dates inside a certificate saved while it was waiting for the boat", async () => {
    const run = await saturdays();
    const certified = withRacingStatement(run.db, /"out_of_service_from".*for share/, (on) =>
      on.update(boats).set({ certifiedPassengers: 5 }).where(eq(boats.id, run.boat.id)),
    );
    await rollSeriesForward(certified, run.shop.id, run.series.id, LATER);
    const added = await run.db
      .selectDistinct({ capacity: trips.capacity })
      .from(trips)
      .where(and(eq(trips.seriesId, run.series.id), gt(trips.startsAt, run.last.startsAt)));
    expect(added).toEqual([{ capacity: 5 }]);
  });

  it("holds the run's own row, never the shop's, and the date it copies", async () => {
    const run = await saturdays();
    const log = countQueries(run.db);
    await rollSeriesForward(log.db, run.shop.id, run.series.id, LATER);
    const locks = log.statements.filter((sent) => / for (share|update|no key update)/.test(sent));
    expect(locks[0]).toMatch(/ for no key update of "trip_series"$/);
    expect(locks[1]).toMatch(/from "trips" .* for share of "trips"$/);
  });

  it("takes the crew schedule before the date it copies when the run has a crew", async () => {
    const run = await saturdays();
    const person = await insertStaff(run.db, run.shop.id, ["captain"]);
    await run.db.insert(tripSeriesCrew).values({
      shopId: run.shop.id,
      seriesId: run.series.id,
      personId: person.id,
    });
    const log = countQueries(run.db);
    await rollSeriesForward(log.db, run.shop.id, run.series.id, LATER);
    const crew = log.statements.findIndex((sent) => sent.includes("crew_schedule"));
    const copied = log.statements.findIndex((sent) =>
      /from "trips" .* for share of "trips"$/.test(sent),
    );
    expect(crew).toBeGreaterThan(-1);
    expect(crew).toBeLessThan(copied);
  });
});
