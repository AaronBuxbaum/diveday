import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  activityEvents,
  boats,
  staffShifts,
  tripAssignments,
  tripSeries,
  trips,
} from "@/db/schema/index";
import { createTrip, listStaff, setTripCrew } from "@/db/trips/trips";
import { mustExist } from "@/lib/platform/must-exist";
import { EVERY_WEEKDAY } from "@/lib/trips/recurrence";
import { fileScopedShopContext } from "@/test/db";
import { insertInterest, insertPerson } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { addDeparture, addRun, copyDeparture } from "./add-departure";

const ctx = fileScopedShopContext();
const at = (hour: number, day = 14) => new Date(Date.UTC(2030, 8, day, hour));
const nobodyAsked = { interestIds: [] };

let author: { shopId: string; actorPersonId: string };
let crewId: string;
beforeEach(async () => {
  const actorPersonId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  author = { shopId: ctx.shop.id, actorPersonId };
  const staff = await listStaff(ctx.db, ctx.shop.id);
  const other = staff.find((entry) => entry.person.id !== actorPersonId);
  crewId = mustExist(other, "another seeded staffer").person.id;
  await ctx.db.insert(staffShifts).values({
    shopId: ctx.shop.id,
    personId: crewId,
    startsAt: at(0, 1),
    endsAt: at(0, 30),
  });
});

const plan = (title: string, hour = 12) => ({
  trip: { shopId: ctx.shop.id, title, startsAt: at(hour), endsAt: at(hour + 3), capacity: 8 },
  crew: [crewId],
});

const run = (title: string, endsOn = "2030-09-16") => ({
  shopId: ctx.shop.id,
  title,
  capacity: 8,
  frequency: "weekly" as const,
  intervalWeeks: 1,
  weekdays: EVERY_WEEKDAY,
  anchorDate: "2030-09-14",
  endsOn,
  timeZone: ctx.shop.timezone,
  template: { startsAt: at(12), endsAt: at(15) },
});

/** The database refuses the next write to a table, as a dropped connection part way through would. */
async function breakWritesTo(table: "trip_assignments" | "interests") {
  await ctx.db.execute(
    sql`create function break_write() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
  );
  await ctx.db.execute(
    sql`create trigger break_write before insert on ${sql.identifier(table)} for each row execute function break_write()`,
  );
  return () => ctx.db.execute(sql`drop function break_write() cascade`);
}

async function titled(title: string) {
  return ctx.db.select({ id: trips.id }).from(trips).where(eq(trips.title, title));
}

async function crewOf(tripId: string) {
  const rows = await ctx.db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, tripId));
  return rows.map((row) => row.personId);
}

async function linesOf(tripId: string) {
  const rows = await ctx.db
    .select({ code: activityEvents.code })
    .from(activityEvents)
    .where(eq(activityEvents.tripId, tripId));
  return rows.map((row) => row.code);
}

describe("a departure is added whole or not at all", () => {
  it("puts up both of the day's boats, their crew and a line each", async () => {
    const added = await addDeparture(ctx.db, author, {
      departure: plan("Dawn reef"),
      also: { ...plan("Dusk reef", 20), crew: [] },
      asked: nobodyAsked,
    });
    expect(added).toMatchObject({ ok: true, count: 2, crewIncomplete: false });
    const [dawn] = await titled("Dawn reef");
    const { id } = mustExist(dawn, "the morning boat");
    expect(await crewOf(id)).toEqual([crewId]);
    expect(await linesOf(id)).toEqual(["departure_added"]);
    expect(await titled("Dusk reef")).toHaveLength(1);
  });

  it("leaves nothing up when the wait list can't come along", async () => {
    const { shopId } = author;
    const full = mustExist(await createTrip(ctx.db, plan("Full boat", 8).trip), "the full boat");
    const waiting = await insertPerson(ctx.db, shopId, { fullName: "Wendy Waiting" });
    await insertInterest(ctx.db, {
      shopId,
      tripId: full.id,
      scope: "departure",
      askedBy: "diver",
      personId: waiting.id,
      askedAt: at(12, 1),
      partySize: 1,
    });
    const add = () =>
      addDeparture(ctx.db, author, {
        departure: plan("Second boat"),
        also: plan("Third boat", 20),
        asked: { interestIds: [], carryFromTripId: full.id },
      });
    const mend = await breakWritesTo("interests");
    await expect(add()).rejects.toThrow();
    expect(await titled("Second boat")).toEqual([]);
    expect(await titled("Third boat")).toEqual([]);

    await mend();
    expect(await add()).toMatchObject({ ok: true, carried: { ok: true, carried: 1 } });
    expect(await titled("Second boat")).toHaveLength(1);
    expect(await titled("Third boat")).toHaveLength(1);
  });

  it("puts up every date of a run with its crew", async () => {
    const added = await addRun(ctx.db, author, {
      run: run("Daily reef"),
      crew: [crewId],
      asked: nobodyAsked,
    });
    expect(added).toMatchObject({ ok: true, count: 3, crewIncomplete: false });
    const dates = await titled("Daily reef");
    expect(dates).toHaveLength(3);
    for (const { id } of dates) expect(await crewOf(id)).toEqual([crewId]);
  });

  it("keeps no run behind when it has no dates", async () => {
    const outcome = await addRun(ctx.db, author, {
      run: run("Never sails", "2030-09-13"),
      crew: [],
      asked: nobodyAsked,
    });
    expect(outcome).toEqual({ ok: false, inTheYardOn: null });
    expect(
      await ctx.db.select().from(tripSeries).where(eq(tripSeries.title, "Never sails")),
    ).toEqual([]);
  });

  it("keeps no run behind when its boat is in the yard on one of its dates", async () => {
    const yard = { outOfServiceFrom: "2030-09-15", outOfServiceUntil: "2030-09-15" };
    const [boat] = await ctx.db
      .insert(boats)
      .values({
        shopId: ctx.shop.id,
        name: "Yard",
        capacity: 10,
        outOfServiceReason: "haul-out",
        ...yard,
      })
      .returning();
    const { id: boatId } = mustExist(boat, "the boat in the yard");
    const outcome = await addRun(ctx.db, author, {
      run: { ...run("Hauled out"), boatId },
      crew: [],
      asked: nobodyAsked,
    });
    expect(outcome).toEqual({ ok: false, inTheYardOn: "2030-09-15" });
    expect(
      await ctx.db.select().from(tripSeries).where(eq(tripSeries.title, "Hauled out")),
    ).toEqual([]);
  });

  it("says the crew are not on, rather than fail, when they can't be saved", async () => {
    const mend = await breakWritesTo("trip_assignments");
    const departure = plan("Wreck run");
    expect(
      await addDeparture(ctx.db, author, { departure, also: null, asked: nobodyAsked }),
    ).toMatchObject({ ok: true, crewIncomplete: true });
    const [source, ...more] = await titled("Wreck run");
    expect(more).toEqual([]);
    const { id: tripId } = mustExist(source, "the departure without its crew");
    expect(await crewOf(tripId)).toEqual([]);

    await mend();
    await setTripCrew(ctx.db, ctx.shop.id, tripId, [crewId]);
    const again = { tripId, startsAt: at(12, 20), sameCrew: true };
    expect(await copyDeparture(ctx.db, author, again)).toEqual({ ok: true, crewCame: true });
    const copy = (await titled("Wreck run")).find((trip) => trip.id !== tripId);
    expect(await crewOf(mustExist(copy, "the copy").id)).toEqual([crewId]);
  });

  it("leaves the departure up when the shop's own rules refuse the crew", async () => {
    await ctx.db.delete(staffShifts).where(eq(staffShifts.personId, crewId));
    const departure = plan("Nobody rostered");
    expect(
      await addDeparture(ctx.db, author, { departure, also: null, asked: nobodyAsked }),
    ).toMatchObject({ ok: true, crewIncomplete: true });
    const [up] = await titled("Nobody rostered");
    expect(await crewOf(mustExist(up, "the departure").id)).toEqual([]);
  });
});
