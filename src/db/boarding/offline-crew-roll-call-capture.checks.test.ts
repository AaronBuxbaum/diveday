import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boats, tripAssignments, tripScheduleDays, trips } from "@/db/schema";
import { editTripSection } from "@/db/trips/trips";
import { nowMs } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { MINUTE, NOBODY, rollCallScenes } from "@/test/roll-call-scenes";
import {
  liveCrewCaptureValid,
  offlineCrewFrontierValid,
  offlineCrewWitness,
} from "./offline-crew-roll-call-capture";

const ctx = fileScopedShopContext();
const { boat, sceneOf, idOf, witnessed } = rollCallScenes(ctx);
const crew = () => sceneOf(ctx.db, "crew");
const witnesses = (on: boolean) => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", on ? "1" : "");
beforeEach(() => witnesses(true));
afterEach(() => vi.unstubAllEnvs());
const DAY = 24 * 60 * MINUTE;

async function context() {
  const [trip] = await ctx.db.select().from(trips).where(eq(trips.id, boat.tripId));
  const [assigned] = await ctx.db
    .select()
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, boat.tripId), eq(tripAssignments.personId, boat.crewId)));
  if (!trip || !assigned) throw new Error("crew fixture missing");
  return {
    shopId: boat.shopId,
    tripId: boat.tripId,
    personId: boat.crewId,
    checkpoint: "departure" as const,
    meetingGeneration: trip.offlineMeetingGeneration,
    incarnation: assigned.offlineIncarnation,
  };
}
type Context = Awaited<ReturnType<typeof context>>;

async function proven() {
  const { rollCallWitness, offlineSnapshotId, meetingDay } = await witnessed(crew());
  return { witness: rollCallWitness, snapshotId: offlineSnapshotId, meetingDay };
}
type Proof = Awaited<ReturnType<typeof proven>>;

const live = async (proof?: Proof, over: Partial<Context> = {}, day = proof?.meetingDay) =>
  liveCrewCaptureValid(ctx.db, { ...(await context()), ...over }, proof, day);

async function stands(proof: Proof, observed: string[] = []) {
  const said = await context();
  const witness = offlineCrewWitness(said, proof);
  if (!witness) throw new Error("witness refused");
  return offlineCrewFrontierValid(ctx.db, {
    ...said,
    snapshotId: witness.snapshotId,
    meetingDay: witness.meetingDay,
    captured: witness.frontier,
    observed,
  });
}

async function firstOfTwoDays() {
  await ctx.db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, boat.tripId));
  await ctx.db.insert(tripScheduleDays).values(
    [1, 2].map((dayNumber) => ({
      tripId: boat.tripId,
      dayNumber,
      startsAt: new Date(nowMs() + (dayNumber - 1) * DAY - 60 * MINUTE),
      endsAt: new Date(nowMs() + (dayNumber - 1) * DAY + 60 * MINUTE),
    })),
  );
}

async function oweRecount() {
  idOf(await crew().send(await witnessed(crew())));
  const [other] = await ctx.db
    .insert(boats)
    .values({ shopId: boat.shopId, name: "Replacement", capacity: 200 })
    .returning();
  const moved = await editTripSection(ctx.db, boat.shopId, boat.tripId, { boatId: other?.id });
  expect(moved).toMatchObject({ ok: true });
}

describe("a crew member counted live", () => {
  it("needs no proof while nothing is owed, and any proof given must hold", async () => {
    expect(await live()).toBe(true);
    const proof = await proven();
    expect(await live(proof)).toBe(true);
    expect(await live(proof, {}, proof.meetingDay + 1)).toBe(false);
    expect(await live({ ...proof, witness: "x" })).toBe(false);
    expect(await live({ ...proof, snapshotId: NOBODY })).toBe(false);
    expect(await live(proof, { meetingGeneration: 99 })).toBe(false);
    expect(await live(proof, { incarnation: NOBODY })).toBe(false);
    idOf(await crew().send({ status: "not_boarded" }));
    expect(await live(proof)).toBe(false);
    witnesses(false);
    expect(await live(proof)).toBe(true);
  });

  it("needs a proof made after the boat changed", async () => {
    const before = await proven();
    await oweRecount();
    expect(await live()).toBe(false);
    expect(await live(before)).toBe(false);
    expect(await live(await proven())).toBe(true);
  });

  it("is refused once the trip's next day has begun", async () => {
    await firstOfTwoDays();
    const proof = await proven();
    expect(await live(proof)).toBe(true);
    advanceClock(DAY);
    expect(await live(proof)).toBe(false);
  });
});

describe("a crew member counted offline", () => {
  it("is taken only for the meeting and the rostering its copy was saved with", async () => {
    const [said, proof] = [await context(), await proven()];
    expect(offlineCrewWitness(said, proof)).toMatchObject({ meetingDay: proof.meetingDay });
    expect(offlineCrewWitness(said, { ...proof, witness: undefined })).toBeNull();
    expect(offlineCrewWitness({ ...said, meetingGeneration: 99 }, proof)).toBeNull();
    expect(offlineCrewWitness({ ...said, incarnation: NOBODY }, proof)).toBeNull();
  });

  it("stands until a later day begins", async () => {
    await firstOfTwoDays();
    const proof = await proven();
    expect(await stands(proof)).toBe(true);
    advanceClock(DAY);
    expect(await stands(proof)).toBe(false);
  });

  it("cannot settle a recount the changed boat still owes", async () => {
    await oweRecount();
    expect(await stands(await proven())).toBe(false);
  });
});
