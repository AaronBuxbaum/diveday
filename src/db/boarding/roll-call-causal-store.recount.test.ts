import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bookings,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripScheduleDays,
  trips,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { nowDate } from "@/lib/time/clock";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { getTripManifest } from "./manifests";
import {
  causalMeetingDay,
  recountApplies,
  recountHasUnknownDay,
  recountKey,
  rollCallProjectionForDb,
} from "./roll-call-causal-store";

type Mark = typeof rollCallEventsBothSubjects.$inferSelect;

describe("where an unresolved count is asked about", () => {
  const shopId = "aaaaaaaa-0000-4000-8000-000000000001";
  const tripId = "aaaaaaaa-0000-4000-8000-000000000002";
  const subjectId = "aaaaaaaa-0000-4000-8000-000000000003";
  const key = (checkpoint: RollCallCheckpoint, day: number, subject = subjectId) =>
    JSON.stringify([shopId, tripId, subject, checkpoint, day]);
  const applies = (keys: string[], checkpoint: RollCallCheckpoint, day: number) =>
    recountApplies(new Set(keys), { shopId, tripId, subjectId, checkpoint, day });

  it("asks from its own checkpoint onward that day, and never before it", () => {
    const afterTwo = [key("after_dive_2", 1)];
    expect(applies(afterTwo, "departure", 1)).toBe(false);
    expect(applies(afterTwo, "after_dive_1", 1)).toBe(false);
    expect(applies(afterTwo, "after_dive_2", 1)).toBe(true);
    expect(applies(afterTwo, "after_dive_3", 1)).toBe(true);
    expect(applies([key("departure", 1)], "departure", 1)).toBe(true);
  });

  it("asks at every checkpoint of a later day, and at none of an earlier one", () => {
    const lastDiveOfDayOne = [key("after_dive_5", 0)];
    expect(applies(lastDiveOfDayOne, "departure", 1)).toBe(true);
    expect(applies(lastDiveOfDayOne, "departure", 2)).toBe(true);
    expect(applies([key("departure", 1)], "after_dive_5", 0)).toBe(false);
  });

  it("asks everywhere about a mark of no known day, until that very count is answered", () => {
    const unknown = key("after_dive_1", -1);
    expect(applies([unknown], "departure", 0)).toBe(true);
    const answered = [unknown, `current:${key("departure", 0)}`];
    expect(applies(answered, "departure", 0)).toBe(false);
    expect(applies(answered, "after_dive_1", 0)).toBe(true);
    expect(applies(answered, "departure", 1)).toBe(true);
    // Answering the unknown day answers nothing about a known one.
    expect(applies([...answered, key("departure", 0)], "departure", 0)).toBe(true);
  });

  it("asks only about the person it names, however their id is cased", () => {
    const theirs = [key("departure", 0, "aaaaaaaa-0000-4000-8000-000000000009")];
    expect(applies(theirs, "departure", 0)).toBe(false);
    expect(
      recountApplies(new Set([key("departure", 0)]), {
        shopId: shopId.toUpperCase(),
        tripId: tripId.toUpperCase(),
        subjectId: subjectId.toUpperCase(),
        checkpoint: "departure",
        day: 0,
      }),
    ).toBe(true);
  });

  it("knows a mark of no known day from one whose day is known", () => {
    const ask = { shopId, tripId, subjectId };
    expect(recountHasUnknownDay(new Set([key("after_dive_5", -1)]), ask)).toBe(true);
    expect(recountHasUnknownDay(new Set([key("departure", 0)]), ask)).toBe(false);
  });
});

/** A stale offline mark and a later live count of the same person, both real rows to vary in memory. */
async function staleThenLive(role: "diver" | "crew") {
  const { db, shop, reef, booking, staff } = await manifestContext();
  const crewId = (await getTripManifest(db, shop.id, reef.id, "departure"))?.crew[0]?.id;
  const [trip] = await db.select().from(trips).where(eq(trips.id, reef.id));
  const [seat] = await db.select().from(bookings).where(eq(bookings.id, booking.booking.id));
  const [otherSeat] = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.tripId, reef.id), ne(bookings.id, booking.booking.id)));
  const [place] = await db
    .select()
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, reef.id), eq(tripAssignments.personId, crewId ?? "")));
  if (!crewId || !trip || !seat || !otherSeat || !place) throw new Error("nobody to count");
  const common = {
    shopId: shop.id,
    tripId: reef.id,
    recordedByPersonId: staff.id,
    checkpoint: "after_dive_2" as const,
    status: "boarded" as const,
    occurredAt: nowDate(),
    ...(role === "diver"
      ? { bookingId: seat.id, offlineAssignmentGeneration: seat.offlineAssignmentGeneration }
      : {
          subjectKind: "crew" as const,
          crewPersonId: crewId,
          offlineCrewAssignmentId: place.offlineIncarnation,
        }),
  };
  const [stale] = await seedRollCallEvidence(db, {
    ...common,
    source: "offline",
    offlineMeetingGeneration: trip.offlineMeetingGeneration + 7,
  });
  const [live] = await seedRollCallEvidence(db, {
    ...common,
    offlineMeetingGeneration: trip.offlineMeetingGeneration,
  });
  if (!stale || !live) throw new Error("the evidence was not written");
  const verified = { captureContext: { ...live.captureContext, liveRecountVerified: true } };
  return { db, stale, live, verified, otherSeat };
}

describe.each(["diver", "crew"] as const)("what a live count of a %s settles", (role) => {
  const project = async (
    vary: (fixture: Awaited<ReturnType<typeof staleThenLive>>) => {
      stale?: Partial<Mark>;
      live?: Partial<Mark>;
      staleDay?: number;
      liveDay?: number;
    },
  ) => {
    const fixture = await staleThenLive(role);
    const { stale = {}, live = {}, staleDay = 1, liveDay = 1 } = vary(fixture);
    const old = { event: { ...fixture.stale, ...stale }, day: staleDay };
    const count = { event: { ...fixture.live, ...live }, day: liveDay };
    const { recount } = await rollCallProjectionForDb(fixture.db, [old, count], {
      allSubjectEvents: true,
    });
    return { open: recount.has(recountKey(old.event, staleDay)), recount, count };
  };

  it("settles the same checkpoint that day without being a verified recount", async () => {
    expect((await project(() => ({}))).open).toBe(false);
    expect((await project(() => ({ live: { statementStatus: "not_boarded" } }))).open).toBe(false);
  });

  it("settles from a later dive that day only as a verified recount", async () => {
    const later = { checkpoint: "after_dive_3" as const };
    expect((await project(() => ({ live: later }))).open).toBe(true);
    expect((await project(({ verified }) => ({ live: { ...later, ...verified } }))).open).toBe(
      false,
    );
    const onDayOne = await project(({ verified }) => ({
      live: { ...later, ...verified },
      staleDay: 0,
      liveDay: 0,
    }));
    expect(onDayOne.open).toBe(false);
  });

  it("never settles from an earlier checkpoint that day", async () => {
    const { open } = await project(({ verified }) => ({
      live: { checkpoint: "after_dive_1", ...verified },
    }));
    expect(open).toBe(true);
  });

  it("settles from a later day only when verified aboard", async () => {
    const dock = { checkpoint: "departure" as const };
    const on = (live: Partial<Mark>, liveDay: number) =>
      project(({ verified }) => ({ live: { ...dock, ...verified, ...live }, liveDay }));
    expect((await on({}, 2)).open).toBe(false);
    expect((await on({ statementStatus: "not_boarded" }, 2)).open).toBe(true);
    expect((await on({ captureContext: null }, 2)).open).toBe(true);
    expect((await on({}, 0)).open).toBe(true);
  });

  it("settles nothing once undone, or when it was stored before the mark it would answer", async () => {
    expect((await project(() => ({ live: { statementStatus: "cleared" } }))).open).toBe(true);
    expect((await project(({ stale }) => ({ live: { seq: stale.seq - 1 } }))).open).toBe(true);
  });

  it("settles nothing from another meeting or another place on the boat", async () => {
    const { open: otherMeeting } = await project(({ live }) => ({
      live: { offlineMeetingGeneration: (live.offlineMeetingGeneration ?? 0) + 1 },
    }));
    expect(otherMeeting).toBe(true);
    const { open: otherPlace } = await project(({ live }) => ({
      live:
        role === "diver"
          ? { offlineAssignmentGeneration: (live.offlineAssignmentGeneration ?? 0) + 1 }
          : { offlineCrewAssignmentId: crypto.randomUUID() },
    }));
    expect(otherPlace).toBe(true);
  });

  it("settles nothing for somebody else", async () => {
    const { open } = await project(({ otherSeat }) => ({
      live: {
        subjectKind: "seat",
        bookingId: otherSeat.id,
        crewPersonId: null,
        offlineAssignmentGeneration: otherSeat.offlineAssignmentGeneration,
        offlineCrewAssignmentId: null,
      },
    }));
    expect(open).toBe(true);
  });

  it("opens a count for an offline mark that names only a place on the boat", async () => {
    const { recount } = await project(() => ({
      stale: { offlineMeetingGeneration: null },
      live: { statementStatus: "cleared" },
    }));
    expect(recount.size).toBe(1);
  });

  it("takes an offline mark that names no place while no witness is asked for one", async () => {
    const nameless = {
      offlineMeetingGeneration: null,
      offlineAssignmentGeneration: null,
      offlineCrewAssignmentId: null,
    };
    const { recount } = await project(() => ({
      stale: nameless,
      live: { statementStatus: "cleared" },
    }));
    expect(recount.size).toBe(0);
  });

  it("opens no count for a mark that left nobody at sea", async () => {
    const lone = async (stale: Partial<Mark>) =>
      (await project(() => ({ stale, live: { statementStatus: "cleared" } }))).recount.size;
    expect(await lone({ statementStatus: "cleared" })).toBe(0);
    expect(await lone({ checkpoint: "departure", statementStatus: "not_boarded" })).toBe(0);
    expect(await lone({ checkpoint: "departure", statementStatus: "cleared" })).toBe(0);
    expect(await lone({ checkpoint: "departure" })).toBe(1);
    expect(await lone({ statementStatus: "not_boarded" })).toBe(1);
  });

  it("answers today's count beside a mark of no known day, unless that mark arrived since", async () => {
    const before = await project(({ verified }) => ({ live: verified, staleDay: -1 }));
    const today = `current:${recountKey(before.count.event, 1)}`;
    expect(before.open).toBe(true);
    expect(before.recount.has(today)).toBe(true);

    const unverified = await project(() => ({ staleDay: -1 }));
    expect([unverified.open, unverified.recount.size]).toEqual([true, 1]);

    const undone = await project(({ verified }) => ({
      live: { ...verified, statementStatus: "cleared" },
      staleDay: -1,
    }));
    expect([undone.open, undone.recount.size]).toEqual([true, 1]);

    const since = await project(({ verified, live }) => ({
      live: verified,
      stale: { seq: live.seq + 1 },
      staleDay: -1,
    }));
    expect([since.open, since.recount.size]).toEqual([true, 1]);
  });

  it("answers nothing today when only one of two marks of no known day came before the count", async () => {
    const { db, stale, live, verified } = await staleThenLive(role);
    const count = { event: { ...live, ...verified }, day: 1 };
    const second = {
      event: { ...stale, id: crypto.randomUUID(), seq: live.seq + 1 },
      day: -1,
    };
    const { recount } = await rollCallProjectionForDb(
      db,
      [{ event: stale, day: -1 }, count, second],
      { allSubjectEvents: true },
    );
    expect([...recount]).toEqual([recountKey(stale, -1)]);
  });
});

it("settles nothing from a stored live count that names no meeting day", async () => {
  const { db, stale, live } = await staleThenLive("diver");
  const open = async () =>
    (await rollCallProjectionForDb(db, [{ event: stale, day: 0 }])).recount.size;
  expect(await open()).toBe(0);
  await db
    .update(rollCallEventsBothSubjects)
    .set({ meetingDay: null })
    .where(eq(rollCallEventsBothSubjects.id, live.id));
  expect(await open()).toBe(1);
});

it("believes a device's meeting day only when it is one of the trip's own days", async () => {
  const { db, stale, live } = await staleThenLive("diver");
  const trip = { shopId: live.shopId, tripId: live.tripId };
  await db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, stale.tripId));
  const read = async () => {
    const answers: number[] = [];
    for (const captured of [undefined, -1, 0, 0.5, 1, 2])
      answers.push(await causalMeetingDay(db, trip, captured));
    return answers;
  };
  expect(await read()).toEqual([0, 0, 0, 0, 0, 0]);
  await db.insert(tripScheduleDays).values(
    [1, 2].map((dayNumber) => ({
      tripId: live.tripId,
      dayNumber,
      startsAt: new Date(`2027-06-1${dayNumber}T14:00:00Z`),
      endsAt: new Date(`2027-06-1${dayNumber}T18:00:00Z`),
    })),
  );
  expect(await read()).toEqual([-1, -1, 0, -1, 1, -1]);
});
