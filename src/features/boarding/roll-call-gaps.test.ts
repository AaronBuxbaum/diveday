import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { upsertExecutedDive } from "@/db/after-the-dive/executed-dives";
import { crewSubject } from "@/db/boarding/roll-call-subject";
import { rollCallEventsBothSubjects, tripsWithDeleted } from "@/db/schema";
import { bookings, tripAssignments } from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { recordDiveNotMade, undoDiveNotMade } from "@/db/trips/dive-not-made";
import { listStaff } from "@/db/trips/trips";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { nowDate, nowMs } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertEach, insertTripAssignment } from "@/test/rows";
import {
  boardAtDeparture,
  HOUR,
  returnedTrip,
} from "@/test/substrate-fixtures/db/roll-call-test-fixtures";
import {
  listRollCallGaps,
  openAfterDiveRollCalls,
  RETURNED_ROLL_CALL_LOOKBACK_MS,
  ROLL_CALL_RESIDUE_MS,
  tripsWithSomebodyMissing,
} from "./roll-call-gaps";

// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext();

/**
 * **The one detector of open head counts** (DOM-H3), read directly. Today, the
 * close-out, the board, the stale-count alert and the recap all ask this
 * reader, so its own suite sits beside it: the cases that must raise a row
 * (a diver recorded not back aboard, a count never finished, a boat with no
 * roll call), the ones that must not (everyone counted back), and the two
 * windows a gap ages through (48 hours of dock work, then 30 days of residue).
 */

async function boat(options: {
  endedHoursAgo: number;
  divers?: number;
  board?: boolean;
  plannedDives?: number;
}) {
  const { db, shop } = ctx;
  const made = await returnedTrip(db, shop.id, {
    endedHoursAgo: options.endedHoursAgo,
    divers: options.divers ?? 3,
    plannedDives: options.plannedDives ?? 2,
  });
  if (options.board !== false) {
    await boardAtDeparture(
      db,
      { shopId: shop.id, tripId: made.trip.id, staffId: made.staffId, bookingIds: made.bookingIds },
      new Date(made.trip.startsAt.getTime() + 60_000),
    );
  }
  let minute = 0;
  const say = async (
    bookingId: string,
    checkpoint: "departure" | "after_dive_1" | "after_dive_2",
    status: "boarded" | "not_boarded",
  ) => {
    minute += 1;
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: made.trip.id,
      bookingId,
      recordedByPersonId: made.staffId,
      status,
      checkpoint,
      source: "live",
      occurredAt: new Date(made.trip.startsAt.getTime() + HOUR + minute * 60_000),
    });
  };
  const gaps = async () =>
    (await listRollCallGaps(db, shop.id, nowDate())).filter((gap) => gap.tripId === made.trip.id);
  return { ...made, say, gaps };
}

describe("listRollCallGaps", () => {
  it("raises a missing diver when somebody is recorded not back aboard after a dive", async () => {
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: 3 });
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    await say(bookingIds[0], "after_dive_2", "not_boarded");
    await say(bookingIds[1], "after_dive_2", "boarded");

    const found = await gaps();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      reason: "missing_diver",
      diveNumber: 2,
      uncounted: 1,
      awaiting: 1,
      total: 3,
      stale: false,
      underway: false,
    });
  });

  it("lists a missing diver as also not counted after the later dive nobody marked them at", async () => {
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: 3 });
    const [lost = "", ...others] = bookingIds;
    await say(lost, "after_dive_1", "not_boarded");
    for (const id of others) {
      await say(id, "after_dive_1", "boarded");
      await say(id, "after_dive_2", "boarded");
    }
    const [found] = await gaps();
    expect(found).toMatchObject({ reason: "missing_diver", diveNumber: 1, uncounted: 1 });
    expect([...(found?.notCountedAfterDive ?? [])]).toEqual([[lost, 2]]);
  });

  it("names the dive a diver was lost on, though an earlier dive's count was never finished", async () => {
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: 3 });
    const [lost = "", back = ""] = bookingIds;
    await say(lost, "after_dive_1", "boarded");
    await say(back, "after_dive_1", "boarded");
    await say(back, "after_dive_2", "boarded");
    await say(lost, "after_dive_2", "not_boarded");
    expect(await gaps()).toMatchObject([
      { reason: "missing_diver", diveNumber: 2, uncounted: 1, awaiting: 1 },
    ]);
  });

  it("raises an unfinished after-dive count when a diver who boarded has no result", async () => {
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: 3 });
    await say(bookingIds[0], "after_dive_1", "boarded");
    await say(bookingIds[1], "after_dive_1", "boarded");

    const [gap] = await gaps();
    expect(gap).toMatchObject({ reason: "after_dive_uncounted", diveNumber: 1, uncounted: 1 });
  });

  it("dates the count from its latest after-dive mark, never from the departure", async () => {
    const { bookingIds, trip, say, gaps } = await boat({ endedHoursAgo: 3 });
    expect(await gaps()).toMatchObject([{ latestMarkedDive: 0, latestMarkAt: null }]);

    await say(bookingIds[0] ?? "", "after_dive_1", "boarded");
    expect(await gaps()).toMatchObject([
      { latestMarkedDive: 1, latestMarkAt: new Date(trip.startsAt.getTime() + HOUR + 60_000) },
    ]);
  });

  it("dates the count from its latest dive, though an earlier dive was filled in after it", async () => {
    const { bookingIds, trip, say, gaps } = await boat({ endedHoursAgo: 3 });
    const [early = "", late = ""] = bookingIds;
    await say(early, "after_dive_2", "boarded");
    await say(late, "after_dive_1", "boarded");
    const [gap] = await gaps();
    expect(gap).toMatchObject({
      diveNumber: 1,
      latestMarkedDive: 2,
      latestMarkAt: new Date(trip.startsAt.getTime() + HOUR + 60_000),
    });
    expect([...(gap?.notCountedAfterDive ?? [])].sort()).toEqual(
      [
        [bookingIds[2], 1],
        [late, 2],
      ].sort(),
    );
  });

  it("dates the count from the latest mark that still stands, divers and crew together", async () => {
    const { db, shop } = ctx;
    const { bookingIds, trip, staffId, say, gaps } = await boat({ endedHoursAgo: 3 });
    await insertTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: staffId });
    const [first = "", second = "", undone = ""] = bookingIds;
    await say(first, "after_dive_1", "boarded");
    await say(second, "after_dive_1", "boarded");
    const at = (minutes: number) => new Date(trip.startsAt.getTime() + HOUR + minutes * 60_000);
    const mark = {
      shopId: shop.id,
      tripId: trip.id,
      recordedByPersonId: staffId,
      checkpoint: "after_dive_1" as const,
      source: "live" as const,
    };
    await seedRollCallEvidence(db, {
      ...mark,
      ...crewSubject(staffId),
      status: "boarded",
      occurredAt: at(1.5),
    });
    await seedRollCallEvidence(db, {
      ...mark,
      bookingId: undone,
      status: "boarded",
      occurredAt: at(8),
    });
    await seedRollCallEvidence(
      db,
      { ...mark, bookingId: undone, status: "cleared", occurredAt: at(9) },
      { observesPrevious: true },
    );
    expect(new Set((await gaps()).map((gap) => gap.latestMarkAt?.getTime()))).toEqual(
      new Set([at(2).getTime()]),
    );
  });

  it("asks after a diver two phones disagree about at the dock", async () => {
    const { db, shop } = ctx;
    const { bookingIds, trip, staffId, say, gaps } = await boat({ endedHoursAgo: 3 });
    const [disputed = "", ...others] = bookingIds;
    for (const id of others)
      for (const checkpoint of ["after_dive_1", "after_dive_2"] as const)
        await say(id, checkpoint, "boarded");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: disputed,
      recordedByPersonId: staffId,
      status: "not_boarded",
      checkpoint: "departure",
      source: "live",
      occurredAt: new Date(trip.startsAt.getTime() + 120_000),
    });
    expect(await gaps()).toMatchObject([
      { reason: "departure_uncounted", diveNumber: 0, uncounted: 1, total: 3 },
    ]);
  });

  it("raises nothing once everyone is counted back after every dive", async () => {
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: 3 });
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    for (const id of bookingIds) await say(id, "after_dive_2", "boarded");

    expect(await gaps()).toEqual([]);
  });

  it("states a boat home with no roll call at all, quietly, as the dock's paperwork", async () => {
    const { gaps } = await boat({ endedHoursAgo: 3, board: false });

    const [gap] = await gaps();
    expect(gap).toMatchObject({ reason: "no_roll_call", diveNumber: 0, uncounted: 3 });
  });

  it("keeps a missing diver as residue after the dock-work window, and drops nothing", async () => {
    const hoursAgo = RETURNED_ROLL_CALL_LOOKBACK_MS / HOUR + 6;
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: hoursAgo });
    await say(bookingIds[0], "after_dive_1", "not_boarded");

    const [gap] = await gaps();
    expect(gap).toMatchObject({ reason: "missing_diver", stale: true });
  });

  it("lets a boat older than the residue window go", async () => {
    const hoursAgo = ROLL_CALL_RESIDUE_MS / HOUR + 6;
    const { bookingIds, say, gaps } = await boat({ endedHoursAgo: hoursAgo });
    await say(bookingIds[0], "after_dive_1", "not_boarded");

    expect(await gaps()).toEqual([]);
  });

  it("answers no trips with no gaps, without reading", async () => {
    const { db, shop } = ctx;
    expect(await listRollCallGaps(db, shop.id, nowDate(), [])).toEqual([]);
  });
});

/**
 * **A dive the crew recorded not made** closes that dive's
 * after-dive count on Today, the way it closes the dive's item on Wrapped up.
 * Only that dive's count, only while nobody has counted or logged
 * the dive since, and never a person: a missing diver, an earlier dive's
 * open count, or another day's dive stays raised.
 */
describe("a dive recorded not made", () => {
  async function notMadeBoat() {
    const made = await boat({ endedHoursAgo: 3 });
    await insertTripAssignment(ctx.db, {
      shopId: ctx.shop.id,
      tripId: made.trip.id,
      personId: made.staffId,
    });
    const word = { shopId: ctx.shop.id, tripId: made.trip.id, personId: made.staffId };
    const notMade = async (diveNumber: number) => {
      advanceClock(1000);
      const outcome = await recordDiveNotMade(ctx.db, { ...word, diveNumber });
      if (!outcome.ok) throw new Error(`test record refused: ${outcome.reason}`);
    };
    const undo = async (diveNumber: number) => {
      advanceClock(1000);
      const outcome = await undoDiveNotMade(ctx.db, { ...word, diveNumber });
      if (!outcome.ok) throw new Error(`test undo refused: ${outcome.reason}`);
    };
    return { ...made, notMade, undo };
  }

  it("closes that dive's after-dive count once everyone is counted back after the dives made", async () => {
    const { bookingIds, say, notMade, gaps } = await notMadeBoat();
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    expect(await gaps()).toMatchObject([{ reason: "after_dive_uncounted", diveNumber: 2 }]);

    await notMade(2);

    expect(await gaps()).toEqual([]);
  });

  it("keeps an earlier dive's open count raised", async () => {
    const { bookingIds, say, notMade, gaps } = await notMadeBoat();
    await say(bookingIds[0], "after_dive_1", "boarded");
    await notMade(2);

    expect(await gaps()).toMatchObject([
      { reason: "after_dive_uncounted", diveNumber: 1, uncounted: 2 },
    ]);
  });

  it("moves to the next dive nobody counted when the first was not made", async () => {
    const { notMade, gaps } = await notMadeBoat();
    await notMade(1);

    expect(await gaps()).toMatchObject([
      { reason: "after_dive_uncounted", diveNumber: 2, uncounted: 3 },
    ]);
  });

  it("never hides a diver recorded not back aboard", async () => {
    const { bookingIds, say, notMade, gaps } = await notMadeBoat();
    await say(bookingIds[0], "after_dive_1", "not_boarded");
    await say(bookingIds[1], "after_dive_1", "boarded");
    await say(bookingIds[2], "after_dive_1", "boarded");
    await notMade(2);

    expect(await gaps()).toMatchObject([{ reason: "missing_diver", diveNumber: 1, uncounted: 1 }]);
  });

  it("raises the count again once the record is undone", async () => {
    const { bookingIds, say, notMade, undo, gaps } = await notMadeBoat();
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    await notMade(2);
    await undo(2);

    expect(await gaps()).toMatchObject([{ reason: "after_dive_uncounted", diveNumber: 2 }]);
  });

  it("gives way to a count of the dive begun after the record", async () => {
    const { bookingIds, say, notMade, gaps } = await notMadeBoat();
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    await notMade(2);
    await say(bookingIds[0], "after_dive_2", "boarded");

    expect(await gaps()).toMatchObject([
      { reason: "after_dive_uncounted", diveNumber: 2, uncounted: 2 },
    ]);
  });

  it("gives way to a log of the dive written after the record", async () => {
    const { bookingIds, say, notMade, gaps, trip, staffId } = await notMadeBoat();
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    await notMade(2);
    const logged = await upsertExecutedDive(ctx.db, {
      shopId: ctx.shop.id,
      tripId: trip.id,
      diveNumber: 2,
      enteredAt: new Date(trip.endsAt.getTime() - HOUR),
      exitedAt: new Date(trip.endsAt.getTime() - HOUR / 2),
      maxDepthMeters: null,
      recordedByPersonId: staffId,
    });
    if (!logged.ok) throw new Error(`test log refused: ${logged.reason}`);

    expect(await gaps()).toMatchObject([{ reason: "after_dive_uncounted", diveNumber: 2 }]);
  });

  it("closes the crew's count of that dive too, and never a crew member recorded not back", async () => {
    const { db, shop } = ctx;
    const { bookingIds, say, notMade, gaps, trip, staffId } = await notMadeBoat();
    for (const id of bookingIds) await say(id, "after_dive_1", "boarded");
    const crewMark = (
      checkpoint: RollCallCheckpoint,
      status: "boarded" | "not_boarded",
      minute: number,
    ) =>
      seedRollCallEvidence(db, {
        shopId: shop.id,
        tripId: trip.id,
        ...crewSubject(staffId),
        recordedByPersonId: staffId,
        status,
        checkpoint,
        source: "live",
        occurredAt: new Date(trip.startsAt.getTime() + minute * 60_000),
      });
    await crewMark("departure", "boarded", 2);
    await crewMark("after_dive_1", "boarded", 90);
    expect((await gaps()).map((gap) => [gap.reason, gap.diveNumber])).toEqual([
      ["after_dive_uncounted", 2],
      ["crew_uncounted", 2],
    ]);
    await notMade(2);
    expect(await gaps()).toEqual([]);

    await crewMark("after_dive_1", "not_boarded", 95);
    expect(await gaps()).toMatchObject([{ reason: "missing_crew", diveNumber: 1 }]);
  });
});

describe("who a crew count is about", () => {
  async function crewedBoat(plannedDives = 2) {
    const made = await boat({ endedHoursAgo: 3, plannedDives });
    const { db, shop } = ctx;
    const [out, ashore] = (await listStaff(db, shop.id))
      .map((member) => member.person.id)
      .filter((id) => id !== made.staffId);
    if (!out || !ashore) throw new Error("the seed needs two more staff for a crew");
    const crew = [out, ashore].map((personId) => ({
      shopId: shop.id,
      tripId: made.trip.id,
      personId,
    }));
    await insertEach(crew, (row) => insertTripAssignment(db, row));
    for (const id of made.bookingIds) {
      await made.say(id, "after_dive_1", "boarded");
      await made.say(id, "after_dive_2", "boarded");
    }
    const crewMark = (
      personId: string,
      checkpoint: RollCallCheckpoint,
      status: "boarded" | "not_boarded",
      minute: number,
    ) =>
      seedRollCallEvidence(db, {
        shopId: shop.id,
        tripId: made.trip.id,
        ...crewSubject(personId),
        recordedByPersonId: made.staffId,
        status,
        checkpoint,
        source: "live",
        occurredAt: new Date(made.trip.startsAt.getTime() + minute * 60_000),
      });
    return { ...made, out, ashore, crewMark };
  }

  it("counts no crew member who stayed ashore", async () => {
    const { out, ashore, crewMark, gaps } = await crewedBoat();
    await crewMark(out, "departure", "boarded", 2);
    await crewMark(ashore, "departure", "not_boarded", 3);

    expect(await gaps()).toMatchObject([{ reason: "crew_uncounted", total: 1, uncounted: 1 }]);
  });

  it("does not also list a crew member recorded not back as never counted on a later dive", async () => {
    const { out, crewMark, gaps } = await crewedBoat();
    await crewMark(out, "departure", "boarded", 2);
    await crewMark(out, "after_dive_1", "not_boarded", 90);

    const [found] = await gaps();

    expect(found).toMatchObject({ reason: "missing_crew", diveNumber: 1 });
    expect([...(found?.notCountedAfterDive?.keys() ?? [])]).toEqual([]);
  });

  it("lists the dive a crew member was not counted after, though an earlier one lost them for a while", async () => {
    const { out, ashore: mate, crewMark, gaps } = await crewedBoat(3);
    await crewMark(mate, "departure", "boarded", 2);
    await crewMark(mate, "after_dive_1", "boarded", 90);
    await crewMark(mate, "after_dive_2", "boarded", 95);
    await crewMark(mate, "after_dive_3", "boarded", 100);
    await crewMark(out, "departure", "boarded", 2);
    await crewMark(out, "after_dive_1", "not_boarded", 90);
    await crewMark(out, "after_dive_2", "boarded", 95);

    const found = (await gaps()).find((gap) => gap.reason === "crew_uncounted");

    expect(found).toMatchObject({ diveNumber: 3 });
    expect([...(found?.notCountedAfterDive ?? [])]).toEqual([[out, 3]]);
  });

  it("counts crew again when the boat changed after their offline taps", async () => {
    const { db } = ctx;
    const { trip, out, crewMark, gaps } = await crewedBoat();
    await crewMark(out, "departure", "boarded", 2);
    await crewMark(out, "after_dive_1", "boarded", 90);
    await crewMark(out, "after_dive_2", "boarded", 180);
    expect(await gaps()).toEqual([]);

    const [seat] = await db
      .select({ incarnation: tripAssignments.offlineIncarnation })
      .from(tripAssignments)
      .where(and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.personId, out)));
    await db
      .update(rollCallEventsBothSubjects)
      .set({
        source: "offline",
        credentialSnapshot: null,
        credentialSnapshotStartedAt: null,
        credentialSnapshotCapturedAt: null,
        offlineMeetingGeneration: 0,
        offlineCrewAssignmentId: seat?.incarnation,
      })
      .where(eq(rollCallEventsBothSubjects.crewPersonId, out));
    expect(await gaps()).toEqual([]);

    await db
      .update(tripsWithDeleted)
      .set({ offlineMeetingGeneration: 1 })
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(await gaps()).toMatchObject([
      { reason: "crew_uncounted", diveNumber: 1, uncounted: 1, awaiting: 1, total: 1 },
    ]);
  });

  it("still says nobody was counted when the only crew tap was undone", async () => {
    const { db, shop } = ctx;
    const { trip, staffId, gaps } = await boat({ endedHoursAgo: 3, board: false });
    await insertTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: staffId });
    const mark = {
      shopId: shop.id,
      tripId: trip.id,
      ...crewSubject(staffId),
      recordedByPersonId: staffId,
      checkpoint: "departure" as const,
      source: "live" as const,
    };
    await seedRollCallEvidence(db, {
      ...mark,
      status: "boarded",
      occurredAt: new Date(trip.startsAt.getTime() + 60_000),
    });
    expect(await gaps()).toMatchObject([
      { reason: "crew_uncounted" },
      { reason: "departure_uncounted", uncounted: 3 },
    ]);

    await seedRollCallEvidence(
      db,
      { ...mark, status: "cleared", occurredAt: new Date(trip.startsAt.getTime() + 120_000) },
      { observesPrevious: true },
    );
    expect(await gaps()).toMatchObject([{ reason: "no_roll_call", uncounted: 3 }]);
  });

  it("never lists the departure among the dives a crew member was not counted after", async () => {
    const { out, ashore: mate, crewMark, gaps } = await crewedBoat();
    await crewMark(mate, "departure", "boarded", 2);
    await crewMark(mate, "after_dive_1", "boarded", 90);
    await crewMark(mate, "after_dive_2", "boarded", 95);
    await crewMark(out, "after_dive_1", "boarded", 90);

    const found = (await gaps()).find((gap) => gap.reason === "crew_uncounted");

    expect([...(found?.notCountedAfterDive ?? [])]).toEqual([[out, 2]]);
  });
});

describe("tripsWithSomebodyMissing", () => {
  it("names only the departures with a missing person, out of those asked about", async () => {
    const { db, shop } = ctx;
    const missing = await boat({ endedHoursAgo: 3 });
    await missing.say(missing.bookingIds[0], "after_dive_1", "not_boarded");
    const unfinished = await boat({ endedHoursAgo: 3 });
    await unfinished.say(unfinished.bookingIds[0], "after_dive_1", "boarded");

    const named = await tripsWithSomebodyMissing(
      db,
      shop.id,
      [missing.trip.id, unfinished.trip.id],
      new Date(nowMs()),
    );
    expect([...named]).toEqual([missing.trip.id]);
  });
});

describe("openAfterDiveRollCalls", () => {
  it("keeps the after-dive gaps the board can point at, and leaves the dock's to Today", async () => {
    const { db, shop } = ctx;
    const afterDive = await boat({ endedHoursAgo: 3 });
    await afterDive.say(afterDive.bookingIds[0], "after_dive_1", "boarded");
    const dock = await boat({ endedHoursAgo: 3, board: false });

    const open = await openAfterDiveRollCalls(db, shop.id, nowDate());
    const ids = open.map((gap) => gap.tripId);
    expect(ids).toContain(afterDive.trip.id);
    expect(ids).not.toContain(dock.trip.id);
  });
});

describe("marks that no longer answer for the count", () => {
  it("answers nothing for a past day when no departures are named", async () => {
    const { db, shop } = ctx;
    const { gaps } = await boat({ endedHoursAgo: 3 });
    expect(await gaps()).not.toEqual([]);
    expect(await listRollCallGaps(db, shop.id, nowDate(), undefined, { historical: true })).toEqual(
      [],
    );
  });

  it("asks the dock for everybody except the diver the desk turned away", async () => {
    const { db } = ctx;
    const { bookingIds, gaps } = await boat({ endedHoursAgo: 3, board: false });
    await db
      .update(bookings)
      .set({ status: "no_show", turnedAwayAt: nowDate() })
      .where(eq(bookings.id, bookingIds[0] ?? ""));

    expect(await gaps()).toMatchObject([{ reason: "no_roll_call", uncounted: 2, total: 2 }]);
  });
});
