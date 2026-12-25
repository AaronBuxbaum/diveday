import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tripScheduleDays, tripsWithDeleted } from "@/db/schema";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  insertBooking,
  insertPerson,
  insertStaff,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import {
  departureRollCallTakenTripIds,
  listCountedAboardBlockedByTrip,
  listDepartureCrewRollCallByTrip,
  onTheWaterByRollCall,
} from "./aboard-reads";
import {
  listAfterDiveRollCallByTrip,
  listBoardedAtAnyCheckpointByTrip,
  listDepartureBoardedByTrip,
  listLatestRollCallsByCheckpoint,
  listStandingDepartureMarksByTrip,
  readAfterDiveRollCallByTrip,
} from "./checkpoint-reads";

const ctx = fileScopedShopContext();
const HOUR = 3_600_000;
const boat = { tripId: "", recorder: "", anna: "", ben: "", cora: "", dan: "" };

type Said = Partial<SeedRollCallEvidenceInput> & Pick<SeedRollCallEvidenceInput, "status">;
const seat = (bookingId: string, said: Said) =>
  seedRollCallEvidence(
    ctx.db,
    {
      shopId: ctx.shop.id,
      tripId: boat.tripId,
      recordedByPersonId: boat.recorder,
      bookingId,
      occurredAt: nowDate(),
      ...said,
    },
    { observesPrevious: true },
  );
const crew = (crewPersonId: string, said: Said) =>
  seedRollCallEvidence(
    ctx.db,
    {
      shopId: ctx.shop.id,
      tripId: boat.tripId,
      recordedByPersonId: boat.recorder,
      subjectKind: "crew",
      crewPersonId,
      occurredAt: nowDate(),
      ...said,
    },
    { observesPrevious: true },
  );

beforeEach(async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id, { startsAt: new Date(nowMs() - HOUR) });
  boat.tripId = trip.id;
  const diver = async (fullName: string) =>
    (
      await insertBooking(db, {
        shopId: shop.id,
        tripId: trip.id,
        personId: (await insertPerson(db, shop.id, { fullName })).id,
      })
    ).id;
  const mate = async (fullName: string) => {
    const person = await insertStaff(db, shop.id, ["captain"], { fullName });
    await insertTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
    return person.id;
  };
  boat.anna = await diver("Anna Diver");
  boat.ben = await diver("Ben Diver");
  boat.cora = await mate("Cora Crew");
  boat.dan = await mate("Dan Crew");
  boat.recorder = boat.cora;
});
const ids = () => [boat.tripId];

async function makeTwoDays() {
  const { db, shop } = ctx;
  const today = nowMs() - HOUR;
  const days = [today - 24 * HOUR, today].map((startsAt, index) => ({
    shopId: shop.id,
    tripId: boat.tripId,
    dayNumber: index + 1,
    startsAt: new Date(startsAt),
    endsAt: new Date(startsAt + 4 * HOUR),
  }));
  await db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, boat.tripId));
  await db.insert(tripScheduleDays).values(days);
  await db
    .update(tripsWithDeleted)
    .set({ startsAt: days[0]?.startsAt, endsAt: days[1]?.endsAt })
    .where(eq(tripsWithDeleted.id, boat.tripId));
}

describe("asked about no trips at all", () => {
  it("answers nobody without a query", async () => {
    const { db, shop } = ctx;
    const asked = vi.spyOn(db, "select");
    try {
      expect((await listCountedAboardBlockedByTrip(db, shop.id, [])).size).toBe(0);
      expect((await listDepartureCrewRollCallByTrip(db, shop.id, [])).size).toBe(0);
      expect((await departureRollCallTakenTripIds(db, shop.id, [])).size).toBe(0);
      expect((await listStandingDepartureMarksByTrip(db, shop.id, [])).size).toBe(0);
      expect((await listBoardedAtAnyCheckpointByTrip(db, shop.id, [])).size).toBe(0);
      expect((await listAfterDiveRollCallByTrip(db, shop.id, [])).size).toBe(0);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      asked.mockRestore();
    }
  });
});

describe("who is on the boat at any checkpoint", () => {
  const aboard = async () =>
    [
      ...((await listBoardedAtAnyCheckpointByTrip(ctx.db, ctx.shop.id, ids())).get(boat.tripId) ??
        []),
    ].toSorted();

  it("names each diver counted aboard, at the dock or after a dive", async () => {
    await seat(boat.anna, { status: "boarded" });
    await seat(boat.ben, { status: "not_boarded" });
    expect(await aboard()).toEqual([boat.anna]);
    await seat(boat.ben, { status: "boarded", checkpoint: "after_dive_1" });
    expect(await aboard()).toEqual([boat.anna, boat.ben].toSorted());
  });

  it("goes by the newest word at each checkpoint", async () => {
    await seat(boat.anna, { status: "boarded" });
    await seat(boat.anna, { status: "cleared" });
    expect(await aboard()).toEqual([]);
    await seat(boat.ben, { status: "boarded" });
    await seat(boat.ben, { status: "not_boarded" });
    expect(await aboard()).toEqual([]);
  });

  it("leaves out a count from another day of the trip", async () => {
    await makeTwoDays();
    await seat(boat.anna, { status: "boarded", meetingDay: 0 });
    await seat(boat.ben, { status: "boarded", meetingDay: 1 });
    expect(await aboard()).toEqual([boat.ben]);
  });
});

describe("who the crew counted at the dock", () => {
  const read = async () => ({
    boarded: await listDepartureBoardedByTrip(ctx.db, ctx.shop.id, ids()),
    standing: Object.fromEntries(
      (await listStandingDepartureMarksByTrip(ctx.db, ctx.shop.id, ids())).get(boat.tripId) ?? [],
    ),
  });

  it("names no departure where nobody boarded", async () => {
    await seat(boat.ben, { status: "not_boarded" });
    expect(await read()).toEqual({
      boarded: new Map(),
      standing: { [boat.ben]: { status: "not_boarded", readinessStatus: null } },
    });
  });

  it("leaves out whoever stayed ashore, and forgets a count that was undone", async () => {
    await seat(boat.anna, { status: "boarded", readinessStatus: "ready" });
    await seat(boat.ben, { status: "not_boarded" });
    expect((await read()).boarded).toEqual(new Map([[boat.tripId, new Set([boat.anna])]]));
    await seat(boat.ben, { status: "cleared" });
    expect((await read()).standing).toEqual({
      [boat.anna]: { status: "boarded", readinessStatus: "ready" },
    });
  });
});

describe("the manifest's own rows", () => {
  it("say a diver not back yesterday came over, and nothing of today's marks", async () => {
    await makeTwoDays();
    const lost = { status: "not_boarded", checkpoint: "after_dive_1" } as const;
    await seat(boat.anna, { ...lost, meetingDay: 0 });
    await seat(boat.ben, { ...lost, meetingDay: 1 });
    const rows = (
      await listLatestRollCallsByCheckpoint(ctx.db, ctx.shop.id, boat.tripId, ["after_dive_1"])
    )[0];
    expect(rows?.get(boat.anna)).toMatchObject({ state: "not_boarded", fromEarlierDay: true });
    expect(rows?.get(boat.ben)).toMatchObject({ state: "not_boarded" });
    expect(rows?.get(boat.ben)).not.toHaveProperty("fromEarlierDay");
  });
});

describe("what the crew said after the dives", () => {
  const read = async () => {
    const all = await readAfterDiveRollCallByTrip(ctx.db, ctx.shop.id, ids());
    const alone = await listAfterDiveRollCallByTrip(ctx.db, ctx.shop.id, ids());
    expect(all.afterDive).toEqual(alone);
    return {
      afterDive: Object.fromEntries(alone.get(boat.tripId) ?? []),
      at: (checkpoint: string) =>
        Object.fromEntries(all.checkpoints.get(boat.tripId)?.get(checkpoint) ?? []),
    };
  };

  it("goes by the newest word at a checkpoint", async () => {
    await seat(boat.anna, { status: "not_boarded", checkpoint: "after_dive_1" });
    await seat(boat.anna, { status: "boarded", checkpoint: "after_dive_1" });
    await seat(boat.ben, { status: "boarded", checkpoint: "after_dive_1" });
    await seat(boat.ben, { status: "not_boarded", checkpoint: "after_dive_1" });
    const said = await read();
    expect(said.afterDive).toEqual({ [boat.anna]: "boarded", [boat.ben]: "missing_after_dive" });
    expect(said.at("after_dive_1")).toEqual({ [boat.anna]: "boarded", [boat.ben]: "not_boarded" });
  });

  it("says nothing of a count that was undone, or one taken at the dock", async () => {
    await seat(boat.anna, { status: "boarded", checkpoint: "after_dive_1" });
    await seat(boat.anna, { status: "cleared", checkpoint: "after_dive_1" });
    await seat(boat.ben, { status: "boarded" });
    expect((await read()).afterDive).toEqual({});
  });

  it.each([
    ["after_dive_1", "after_dive_2"],
    ["after_dive_2", "after_dive_1"],
  ] as const)("lets aboard at %s outrank not back at %s", async (back, lost) => {
    await seat(boat.anna, { status: "not_boarded", checkpoint: lost });
    await seat(boat.anna, { status: "boarded", checkpoint: back });
    await seat(boat.ben, { status: "boarded", checkpoint: back });
    await seat(boat.ben, { status: "not_boarded", checkpoint: lost });
    const said = await read();
    expect(said.afterDive).toEqual({ [boat.anna]: "boarded", [boat.ben]: "boarded" });
    expect(said.at(lost)).toEqual({ [boat.anna]: "not_boarded", [boat.ben]: "not_boarded" });
  });
});

it("asks for a recount of only the divers counted before the meeting place or time changed", async () => {
  await seat(boat.anna, { status: "boarded", source: "offline", offlineMeetingGeneration: 41 });
  await seat(boat.ben, { status: "boarded" });
  const { uncertain } = await readAfterDiveRollCallByTrip(ctx.db, ctx.shop.id, ids());
  expect(uncertain).toEqual(new Map([[boat.tripId, new Set([boat.anna])]]));
});

describe("divers counted aboard while blocked", () => {
  const blocked = { status: "boarded", readinessStatus: "blocked" } as const;
  const read = async () =>
    Object.fromEntries(
      (await listCountedAboardBlockedByTrip(ctx.db, ctx.shop.id, ids())).get(boat.tripId) ?? [],
    );

  it("names the earliest checkpoint and what blocked them there", async () => {
    await seat(boat.anna, {
      ...blocked,
      checkpoint: "after_dive_1",
      readinessBlockers: [{ code: "medical_review" }],
    });
    await seat(boat.anna, { ...blocked, readinessBlockers: [{ code: "waiver_not_sent" }] });
    await seat(boat.anna, {
      ...blocked,
      checkpoint: "after_dive_2",
      readinessBlockers: [{ code: "waiver_lapsed" }],
    });
    expect(await read()).toEqual({
      [boat.anna]: { checkpoint: "departure", blockers: [{ code: "waiver_not_sent" }] },
    });
  });

  it("still names a diver whose blockers were not kept", async () => {
    await seat(boat.anna, { ...blocked, readinessBlockers: null });
    expect(await read()).toEqual({ [boat.anna]: { checkpoint: "departure", blockers: [] } });
  });

  it("drops one who was counted again as ready, left ashore or undone", async () => {
    await seat(boat.anna, blocked);
    await seat(boat.anna, { status: "boarded", readinessStatus: "ready" });
    await seat(boat.ben, blocked);
    await seat(boat.ben, { status: "not_boarded" });
    expect(await read()).toEqual({});
  });
});

describe("the crew's own count at the dock", () => {
  const read = async () =>
    Object.fromEntries(
      (await listDepartureCrewRollCallByTrip(ctx.db, ctx.shop.id, ids())).get(boat.tripId) ?? [],
    );

  it("keeps each person's newest word", async () => {
    await crew(boat.cora, { status: "not_boarded" });
    await crew(boat.cora, { status: "boarded" });
    await crew(boat.dan, { status: "boarded" });
    await crew(boat.dan, { status: "not_boarded" });
    expect(await read()).toEqual({ [boat.cora]: "boarded", [boat.dan]: "not_boarded" });
  });

  it("forgets somebody whose count was undone, and hears nothing after a dive", async () => {
    await crew(boat.cora, { status: "boarded" });
    await crew(boat.cora, { status: "cleared" });
    await crew(boat.dan, { status: "boarded", checkpoint: "after_dive_1" });
    expect(await read()).toEqual({});
  });
});

describe("whether one diver is on the water", () => {
  const presence = (bookingId: string) =>
    onTheWaterByRollCall(ctx.db, { shopId: ctx.shop.id, tripId: boat.tripId, bookingId });

  it("is unknown when their only count was made before the meeting place or time changed", async () => {
    const tapped = { status: "boarded", source: "offline" } as const;
    await seat(boat.anna, tapped);
    expect(await presence(boat.anna)).toBe("boarded");
    await seat(boat.ben, { ...tapped, offlineMeetingGeneration: 41 });
    expect(await presence(boat.ben)).toBe("uncertain");
  });

  it("is unknown for a staffer in a seat whose crew count went stale", async () => {
    const { db, shop } = ctx;
    const own = await insertBooking(db, {
      shopId: shop.id,
      tripId: boat.tripId,
      personId: boat.dan,
    });
    expect(await presence(own.id)).toBeNull();
    await crew(boat.dan, { status: "boarded", source: "offline", offlineMeetingGeneration: 41 });
    expect(await presence(own.id)).toBe("uncertain");
  });
});
