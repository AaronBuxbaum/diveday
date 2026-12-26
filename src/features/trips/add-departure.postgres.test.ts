import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import type { AppDb } from "@/db/client";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { staffShifts, tripAssignments, trips } from "@/db/schema/index";
import { changeTripCrewOutcome, createTrip } from "@/db/trips/trips";
import { mustExist } from "@/lib/platform/must-exist";
import { nowMs } from "@/lib/time/clock";
import { EVERY_WEEKDAY } from "@/lib/trips/recurrence";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { insertInterest, insertPerson, insertShop, insertUserAccount } from "@/test/rows";
import { addDeparture, addRun } from "./add-departure";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

async function desk(db: AppDb) {
  const { id: shopId } = await insertShop(db, { name: "Reef", slug: "reef", timezone: "UTC" });
  const boss = await insertPerson(db, shopId, { fullName: "Boss", roles: ["owner"] });
  await insertUserAccount(db, boss.id, { email: "boss@example.com", status: "active" });
  const mate = await insertPerson(db, shopId, { fullName: "Dee", roles: ["divemaster"] });
  const startsAt = new Date(Math.ceil(nowMs() / DAY_MS) * DAY_MS + 3 * DAY_MS + 9 * HOUR_MS);
  await db.insert(staffShifts).values({
    shopId,
    personId: mate.id,
    startsAt: new Date(startsAt.getTime() - DAY_MS),
    endsAt: new Date(startsAt.getTime() + 10 * DAY_MS),
  });
  const endsAt = new Date(startsAt.getTime() + 4 * HOUR_MS);
  const author = { shopId, actorPersonId: boss.id };
  return { author, crew: [mate.id], shape: { shopId, startsAt, endsAt, capacity: 8 } };
}

describePostgres("adding departures beside the rest of the shop", () => {
  it("finishes, and so does a merge of a diver waiting for the new boat", async () => {
    const pg = await postgresTestDb();
    const { author, crew, shape } = await desk(pg.db);
    const { shopId, actorPersonId } = author;
    const waiting = await insertPerson(pg.db, shopId, { fullName: "Wendy Waiting" });
    const twin = await insertPerson(pg.db, shopId, { fullName: "Wendy Waiting" });
    const full = mustExist(await createTrip(pg.db, { ...shape, title: "Full boat" }), "a boat");
    await insertInterest(pg.db, {
      shopId,
      tripId: full.id,
      scope: "departure",
      askedBy: "diver",
      personId: waiting.id,
      askedAt: new Date(nowMs()),
      partySize: 1,
    });
    let merging: Promise<unknown> | undefined;
    let adding: Promise<unknown> | undefined;
    await pg.connect().transaction(async (tx) => {
      await lockBoardingCertificationEvidence(tx, shopId, "boarding");
      merging = mergeDiverRecords({
        db: pg.connect(),
        shopId,
        personId: twin.id,
        survivorId: waiting.id,
        actorPersonId,
      });
      merging.catch(() => undefined);
      await waitForLockWaiters(pg.db, 1);
      adding = addDeparture(pg.connect(), author, {
        departure: { trip: { ...shape, title: "Second boat" }, crew },
        also: null,
        asked: { interestIds: [], carryFromTripId: full.id },
      });
      adding.catch(() => undefined);
      await waitForLockWaiters(pg.db, 2);
    });
    await merging;
    expect(await adding).toMatchObject({ ok: true, crewIncomplete: false });
  });

  it("crews a run one date at a time, so another boat's crew can change in between", async () => {
    const pg = await postgresTestDb();
    const { author, crew, shape } = await desk(pg.db);
    const [onDuty] = crew;
    const before = {
      startsAt: new Date(nowMs() + HOUR_MS),
      endsAt: new Date(nowMs() + 2 * HOUR_MS),
    };
    const today = await createTrip(pg.db, { ...shape, ...before, title: "Today" });
    await pg.db.execute(
      sql`create function hold_crew() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(281035); return new; end $$`,
    );
    await pg.db.execute(
      sql`create trigger hold_crew before insert on trip_assignments for each row execute function hold_crew()`,
    );
    const gate = await holdRowLock(pg, sql`select pg_advisory_xact_lock(281035)`);
    const adding = addRun(pg.connect(), author, {
      run: {
        ...shape,
        title: "Daily",
        frequency: "weekly",
        intervalWeeks: 1,
        weekdays: EVERY_WEEKDAY,
        anchorDate: shape.startsAt.toISOString().slice(0, 10),
        endsOn: null,
        timeZone: "UTC",
        template: { startsAt: shape.startsAt, endsAt: shape.endsAt },
      },
      crew,
      asked: { interestIds: [] },
    });
    adding.catch(() => undefined);
    let changing: ReturnType<typeof changeTripCrewOutcome> | undefined;
    let daysCrewed = Number.NaN;
    try {
      await waitForLockWaiters(pg.db, 1);
      changing = changeTripCrewOutcome(
        pg.connect(),
        author.shopId,
        mustExist(today, "today's boat").id,
        { operation: "assign", personId: mustExist(onDuty, "the divemaster") },
        { actorPersonId: author.actorPersonId },
      ).then(async (outcome) => {
        const rows = await pg.db
          .select({ tripId: tripAssignments.tripId })
          .from(tripAssignments)
          .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
          .where(eq(trips.title, "Daily"));
        daysCrewed = rows.length;
        return outcome;
      });
      changing.catch(() => undefined);
      await waitForLockWaiters(pg.db, 2);
    } finally {
      await gate.release();
    }
    expect((await changing)?.ok).toBe(true);
    const added = await adding;
    expect(added).toMatchObject({ ok: true });
    expect(daysCrewed).toBeLessThan(5);
    expect(daysCrewed).toBeGreaterThan(0);
  });
});
