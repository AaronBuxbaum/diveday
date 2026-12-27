import { and, asc, eq, isNull } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  boats,
  includingDeleted,
  shops,
  tripAssignments,
  tripDives,
  tripSeries,
  tripSeriesCrew,
  tripsWithDeleted,
} from "@/db/schema";
import { createBoat, editBoatWithinCertificate } from "@/features/crew-and-boats/boats/store";
import { calendarDateInTimezone, calendarDateWeekday } from "@/lib/time/calendar-date";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { weekdaySetFrom } from "@/lib/trips/recurrence";
import { fakeCheckout, fakeEmail } from "@/test/fakes";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { insertStaff, insertTrip, insertTripAssignment } from "@/test/rows";
import { changeTripCrewOutcome, moveTripCrewMember, setTripCrew } from "./trips-crew";
import { swapTripCrew } from "./trips-crew-swap";
import { editTripSection } from "./trips-record";
import { deleteTrip } from "./trips-schedule";
import { createTripSeries } from "./trips-series";
import {
  applyDetailsToFutureSeries,
  cancelFutureSeriesTrips,
  editSeriesCadence,
  setSeriesRepeat,
  setSeriesStandingCrew,
} from "./trips-series-edit";
import { rollSeriesForward } from "./trips-series-roll";

const DAY_MS = 24 * HOUR_MS;
const WEEKS_APART = 8;
const TRIP_MS = 4 * HOUR_MS;

type World = {
  shopId: string;
  ownerId: string;
  boatId: string;
  spareBoatId: string;
  seriesId: string;
  now: Date;
  dates: [string, string, string];
  charterId: string;
  crew: Record<"cap" | "mate" | "ivo", string>;
};
type Op = (db: AppDb, world: World) => Promise<unknown>;

const nextRollOf = (now: Date) => new Date(now.getTime() + WEEKS_APART * 7 * DAY_MS);

async function run(db: AppDb): Promise<World> {
  const shop = await raceShop(db);
  await db.update(shops).set({ crewScheduleEnabled: false }).where(eq(shops.id, shop.id));
  const owner = await insertStaff(db, shop.id, ["owner"]);
  const boat = await createBoat(db, { shopId: shop.id, name: "One", capacity: 12 });
  const spare = await createBoat(db, { shopId: shop.id, name: "Two", capacity: 12 });
  const now = new Date(nowMs());
  const startsAt = new Date(Math.ceil(now.getTime() / DAY_MS) * DAY_MS + DAY_MS + 8 * HOUR_MS);
  const anchorDate = calendarDateInTimezone(startsAt, "UTC");
  const made = await createTripSeries(db, {
    shopId: shop.id,
    title: "Reef",
    capacity: 8,
    plannedDives: 2,
    frequency: "weekly",
    intervalWeeks: WEEKS_APART,
    weekdays: weekdaySetFrom([calendarDateWeekday(anchorDate)]),
    anchorDate,
    endsOn: null,
    timeZone: "UTC",
    boatId: boat.id,
    template: { startsAt, endsAt: new Date(startsAt.getTime() + TRIP_MS) },
  });
  const [first, second, third] = made?.trips ?? [];
  if (!made || !first || !second || !third) throw new Error("three dates expected");
  const hand = async (name: string, role: "captain" | "divemaster") => {
    const person = await insertStaff(db, shop.id, [role], {
      fullName: name,
      email: `${name}@example.com`,
      account: null,
    });
    return person.id;
  };
  const crew = {
    cap: await hand("cap", "captain"),
    mate: await hand("mate", "captain"),
    ivo: await hand("ivo", "divemaster"),
  };
  const charter = await insertTrip(db, shop.id, {
    title: "Charter",
    startsAt: new Date(third.startsAt.getTime() + WEEKS_APART * 7 * DAY_MS),
    endsAt: new Date(third.endsAt.getTime() + WEEKS_APART * 7 * DAY_MS),
    capacity: 4,
  });
  await db
    .update(tripsWithDeleted)
    .set({ title: "Reef, renamed", priceCents: 9000 })
    .where(eq(tripsWithDeleted.id, first.id));
  await db
    .update(tripsWithDeleted)
    .set({ title: "Wreck" })
    .where(eq(tripsWithDeleted.id, second.id));
  await insertTripAssignment(db, { shopId: shop.id, tripId: first.id, personId: crew.cap });
  await insertTripAssignment(db, { shopId: shop.id, tripId: second.id, personId: crew.ivo });
  await insertTripAssignment(db, {
    shopId: shop.id,
    tripId: charter.id,
    personId: crew.mate,
    coverAskedAt: now,
  });
  return {
    shopId: shop.id,
    ownerId: owner.id,
    boatId: boat.id,
    spareBoatId: spare.id,
    seriesId: made.series.id,
    now,
    dates: [first.id, second.id, third.id],
    charterId: charter.id,
    crew,
  };
}

const standingRun = async (db: AppDb): Promise<World> => {
  const world = await run(db);
  await db
    .insert(tripSeriesCrew)
    .values({ shopId: world.shopId, seriesId: world.seriesId, personId: world.crew.cap });
  return world;
};

const roll: Op = (db, w) => rollSeriesForward(db, w.shopId, w.seriesId, nextRollOf(w.now));
const applyFrom =
  (date: 0 | 1): Op =>
  (db, w) =>
    applyDetailsToFutureSeries(db, {
      shopId: w.shopId,
      seriesId: w.seriesId,
      sourceTripId: w.dates[date],
      now: w.now,
    });
const standingFrom =
  (date: 0 | 1): Op =>
  (db, w) =>
    setSeriesStandingCrew(db, {
      shopId: w.shopId,
      seriesId: w.seriesId,
      sourceTripId: w.dates[date],
      standing: true,
      actorPersonId: w.ownerId,
      now: w.now,
    });
const cancelEveryDate: Op = (db, w) =>
  cancelFutureSeriesTrips(db, {
    shopId: w.shopId,
    seriesId: w.seriesId,
    calledByPersonId: w.ownerId,
    now: w.now,
    provider: fakeEmail().provider,
    checkout: fakeCheckout(),
  });
const stopRepeating: Op = (db, w) => setSeriesRepeat(db, w.shopId, w.seriesId, false, w.now);
const everyFourWeeks: Op = async (db, w) => {
  const [series] = await db.select().from(tripSeries).where(eq(tripSeries.id, w.seriesId));
  if (!series) return null;
  return editSeriesCadence(
    db,
    w.shopId,
    w.seriesId,
    { intervalWeeks: WEEKS_APART / 2, weekdays: series.weekdayMask, endsOn: null },
    w.now,
  );
};
const deleteLastDate: Op = (db, w) => deleteTrip(db, w.shopId, w.dates[2]);
const threeDives: Op = (db, w) =>
  editTripSection(db, w.shopId, w.dates[2], {
    title: "Three tanks",
    plannedDives: 3,
    dives: [1, 2, 3].map((diveNumber) => ({ diveNumber, title: `Dive ${diveNumber}` })),
  });
const toSpareBoat: Op = (db, w) =>
  editTripSection(db, w.shopId, w.dates[2], { boatId: w.spareBoatId });
const certifyFor =
  (certifiedPassengers: number): Op =>
  (db, w) =>
    editBoatWithinCertificate(db, {
      shopId: w.shopId,
      boatId: w.boatId,
      name: "One",
      capacity: 12,
      description: null,
      papers: {
        certifiedPassengers,
        certifiedTotalPersons: null,
        coiExpiresOn: null,
        inspectionDueOn: null,
        registrationExpiresOn: null,
        insuranceExpiresOn: null,
      },
      timeZone: "UTC",
      actorPersonId: w.ownerId,
      now: w.now,
    });
const capCoversTheCharter: Op = (db, w) =>
  swapTripCrew(db, w.shopId, {
    tripId: w.charterId,
    onPersonId: w.crew.cap,
    offPersonId: w.crew.mate,
  });
const capOnTheCharter: Op = (db, w) =>
  changeTripCrewOutcome(db, w.shopId, w.charterId, {
    operation: "assign",
    personId: w.crew.cap,
  });
const capMovedToTheCharter: Op = (db, w) =>
  moveTripCrewMember(db, w.shopId, {
    personId: w.crew.cap,
    fromTripId: w.dates[0],
    toTripId: w.charterId,
  });
const ivoOnTheLastDate: Op = (db, w) =>
  changeTripCrewOutcome(db, w.shopId, w.dates[2], { operation: "assign", personId: w.crew.ivo });
const charterCrewIsCap: Op = (db, w) => setTripCrew(db, w.shopId, w.charterId, [w.crew.cap]);

async function board(db: AppDb, w: World) {
  const trips = await db
    .select()
    .from(includingDeleted(tripsWithDeleted))
    .where(eq(tripsWithDeleted.seriesId, w.seriesId))
    .orderBy(asc(tripsWithDeleted.startsAt));
  const crew = await db
    .select({
      tripId: tripsWithDeleted.id,
      personId: tripAssignments.personId,
      startsAt: tripsWithDeleted.startsAt,
    })
    .from(tripAssignments)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
    .where(and(eq(tripsWithDeleted.shopId, w.shopId), isNull(tripsWithDeleted.deletedAt)));
  return {
    trips,
    live: trips.filter((trip) => trip.deletedAt === null && trip.status === "scheduled"),
    crew,
  };
}
type Board = Awaited<ReturnType<typeof board>>;

async function runBroken(db: AppDb, w: World, { trips, live, crew }: Board) {
  const slots = trips.map((trip) => trip.seriesOccurrenceDate);
  if (new Set(slots).size !== slots.length) return `a date made twice: ${slots}`;
  const [series] = await db.select().from(tripSeries).where(eq(tripSeries.id, w.seriesId));
  if (series?.occurrenceCount !== trips.length) {
    return `${series?.occurrenceCount} dates counted, ${trips.length} made`;
  }
  const hulls = await db.select().from(boats).where(eq(boats.shopId, w.shopId));
  for (const trip of live) {
    const certificate = hulls.find((hull) => hull.id === trip.boatId)?.certifiedPassengers;
    if (certificate && trip.capacity > certificate) {
      return `${trip.capacity} seats on a boat certified for ${certificate}`;
    }
    const dives = await db.select().from(tripDives).where(eq(tripDives.tripId, trip.id));
    if (dives.length !== trip.plannedDives) {
      return `${trip.title}: ${trip.plannedDives} dives planned, ${dives.length} listed`;
    }
    if (trip.title === "Three tanks" && trip.plannedDives !== 3) return "half an edit was copied";
  }
  const places = crew.map((row) => `${row.personId}@${row.startsAt.toISOString()}`);
  if (new Set(places).size !== places.length) return "one person on two boats at once";
  return null;
}

type Rule = (db: AppDb, w: World, board: Board) => Promise<string | null> | string | null;

const nothingLeft: Rule = (_db, _w, { live }) =>
  live.length > 0 ? `${live.length} dates still sail after every date was called off` : null;
const oneTitle: Rule = (_db, _w, { live }) => {
  const titles = new Set(live.map((trip) => trip.title));
  return titles.size > 1 ? `dates disagree: ${[...titles].join(", ")}` : null;
};
const crewStands: Rule = async (db, w, { live, crew }) => {
  const standing = await db
    .select({ personId: tripSeriesCrew.personId })
    .from(tripSeriesCrew)
    .where(eq(tripSeriesCrew.seriesId, w.seriesId));
  if (standing.length !== 1) return `${standing.length} standing crew, one was set`;
  const others = live.filter(
    (trip) =>
      trip.id !== w.dates[0] &&
      trip.id !== w.dates[1] &&
      !crew.some((row) => row.tripId === trip.id && row.personId === standing[0]?.personId),
  );
  return others.length > 0 ? `${others.length} dates without the standing crew` : null;
};

const landedWell = (answer: unknown) =>
  answer === true ||
  (typeof answer === "object" && answer !== null && !("ok" in answer && answer.ok !== true));

async function everyPair(
  makeWorld: (db: AppDb) => Promise<World>,
  doors: Record<string, Op>,
  { after = {}, skip = () => false }: Options = {},
) {
  const pg = await postgresTestDb();
  const broken: string[] = [];
  const landed = new Set<string>();
  let waited = 0;
  for (const [name, paused] of Object.entries(doors)) {
    for (const [other, meanwhile] of Object.entries(doors)) {
      if (skip(name, other)) continue;
      const walk = await interruptAtEveryStatement(pg, {
        makeWorld,
        paused,
        meanwhile: [meanwhile],
        check: async (db, world, answers) => {
          if (landedWell(answers.paused)) landed.add(name);
          const now = await board(db, world);
          const wrong = await runBroken(db, world, now);
          if (wrong) return wrong;
          const answered = { [name]: answers.paused, [other]: answers.meanwhile[0] };
          for (const [door, rule] of Object.entries(after)) {
            const said = landedWell(answered[door]) ? await rule(db, world, now) : null;
            if (said) return said;
          }
          return null;
        },
      });
      broken.push(...walk.broken.map((line) => `${name} / ${other}, ${line}`));
      waited += walk.waited;
    }
  }
  expect(broken).toEqual([]);
  expect(waited).toBeGreaterThan(0);
  expect([...landed].sort()).toEqual(Object.keys(doors).sort());
}
type Options = {
  after?: Record<string, Rule>;
  skip?: (paused: string, meanwhile: string) => boolean;
};

const WALK = { timeout: 300_000 };
const withoutRoll = (paused: string, meanwhile: string) =>
  paused !== "roll" && meanwhile !== "roll";

describePostgres("a repeating trip's next dates beside other writes, at every statement", () => {
  it("leaves no date sailing after every date is called off", WALK, async () => {
    await everyPair(
      run,
      {
        roll,
        "call every date off": cancelEveryDate,
        "stop repeating": stopRepeating,
        "delete the last date": deleteLastDate,
      },
      { after: { "call every date off": nothingLeft } },
    );
  });

  it("copies one date's details to every date", WALK, async () => {
    await everyPair(
      run,
      { roll, "apply the first date": applyFrom(0), "apply the second date": applyFrom(1) },
      { after: { "apply the first date": oneTitle, "apply the second date": oneTitle } },
    );
  });

  it("copies a date whole, inside its boat's certificate", WALK, async () => {
    await everyPair(
      run,
      {
        roll,
        "make the last date three dives": threeDives,
        "put the last date on the spare boat": toSpareBoat,
        "certify the boat for five": async (db, w) => {
          await db
            .update(tripsWithDeleted)
            .set({ capacity: 5 })
            .where(eq(tripsWithDeleted.seriesId, w.seriesId));
          return certifyFor(5)(db, w);
        },
        "run it every four weeks": everyFourWeeks,
        "delete the last date": deleteLastDate,
      },
      { skip: withoutRoll },
    );
  });

  it("gives every date the standing crew", WALK, async () => {
    await everyPair(
      run,
      { roll, "stand the captain": standingFrom(0), "stand Ivo": standingFrom(1) },
      { after: { "stand the captain": crewStands, "stand Ivo": crewStands } },
    );
  });

  it("never seats one person on two boats at once", WALK, async () => {
    await everyPair(
      standingRun,
      {
        roll,
        "the captain covers the charter": capCoversTheCharter,
        "put the captain on the charter": capOnTheCharter,
        "move the captain to the charter": capMovedToTheCharter,
        "save the charter's crew": charterCrewIsCap,
        "put Ivo on the last date": ivoOnTheLastDate,
        "certify the boat for nine": certifyFor(9),
        "put the last date on the spare boat": toSpareBoat,
      },
      { skip: withoutRoll },
    );
  });
});
