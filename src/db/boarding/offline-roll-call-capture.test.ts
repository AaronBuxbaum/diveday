import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boats, bookings, tripScheduleDays, trips } from "@/db/schema";
import { editTripSection } from "@/db/trips/trips";
import {
  canonicalRollCallEvidenceId,
  clientRollCallEvidenceId,
} from "@/lib/boarding/roll-call-causality";
import { nowMs } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { MINUTE, NOBODY, rollCallScenes, TAP } from "@/test/roll-call-scenes";
import { validateOfflineRollCallCapture } from "./offline-roll-call-capture";

const ctx = fileScopedShopContext();
const { boat, sceneOf, idOf, witnessed } = rollCallScenes(ctx);
const diver = () => sceneOf(ctx.db, "diver");
const witnesses = (on: boolean) => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", on ? "1" : "");
beforeEach(() => witnesses(true));
afterEach(() => vi.unstubAllEnvs());

const REFUSED = { ok: false };
const DAY = 24 * 60 * MINUTE;

type Capture = Parameters<typeof validateOfflineRollCallCapture>[1];
type Seat = Parameters<typeof validateOfflineRollCallCapture>[3];

async function check(capture: Partial<Capture>, seat: Partial<Seat> = {}) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, boat.bookingId));
  if (!booking) throw new Error("seat missing");
  return validateOfflineRollCallCapture(
    ctx.db,
    { shopId: boat.shopId, tripId: boat.tripId, bookingId: boat.bookingId, ...capture },
    "departure",
    { ...booking, offlineMeetingGeneration: await meetingGeneration(), ...seat },
  );
}
const meetingGeneration = async () => {
  const [trip] = await ctx.db.select().from(trips).where(eq(trips.id, boat.tripId));
  if (!trip) throw new Error("trip missing");
  return trip.offlineMeetingGeneration;
};

const evidence = (id: string) => canonicalRollCallEvidenceId({ id, clientEventId: null });

async function offlineTap() {
  const { rollCallWitness, offlineSnapshotId, meetingDay } = await witnessed(diver());
  return {
    source: "offline" as const,
    rollCallWitness,
    offlineSnapshotId,
    meetingDay,
  };
}
async function recount() {
  const { rollCallWitness, offlineSnapshotId, meetingDay } = await witnessed(diver());
  return {
    meetingDay,
    liveRecountProof: { witness: rollCallWitness, snapshotId: offlineSnapshotId, meetingDay },
  };
}
async function review() {
  const { rollCallWitness, offlineSnapshotId, meetingDay } = await witnessed(diver());
  return {
    meetingDay,
    offlineSnapshotId,
    reviewWitness: rollCallWitness,
    reviewOriginalWitness: rollCallWitness,
    reviewOriginalSnapshotId: offlineSnapshotId,
    reviewOriginalMeetingDay: meetingDay,
  };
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

describe("a tap made offline", () => {
  it("stands when nothing moved since its copy was saved", async () => {
    expect(await check(await offlineTap())).toMatchObject({
      ok: true,
      liveRecountVerified: false,
      witness: { meetingDay: 0 },
    });
  });

  it("needs its proof while proofs are on, and carries none while they are off", async () => {
    const tap = await offlineTap();
    expect(await check({ ...tap, rollCallWitness: undefined })).toStrictEqual(REFUSED);
    witnesses(false);
    expect(await check(tap)).toStrictEqual(REFUSED);
    expect(await check({ ...tap, rollCallWitness: undefined })).toStrictEqual({
      ok: true,
      witness: null,
      liveRecountVerified: false,
    });
  });

  it("is refused for another copy, another day, a moved meeting or a reseated diver", async () => {
    const tap = await offlineTap();
    expect(await check({ ...tap, rollCallWitness: "x" })).toStrictEqual(REFUSED);
    expect(await check({ ...tap, offlineSnapshotId: NOBODY })).toStrictEqual(REFUSED);
    expect(await check({ ...tap, meetingDay: 1 })).toStrictEqual(REFUSED);
    expect(await check(tap, { offlineMeetingGeneration: 99 })).toStrictEqual(REFUSED);
    expect(await check(tap, { offlineAssignmentGeneration: 99 })).toStrictEqual(REFUSED);
  });

  it("is refused once somebody counted this diver after the copy was saved", async () => {
    const tap = await offlineTap();
    idOf(await diver().send({ status: "not_boarded" }));
    expect(await check(tap)).toStrictEqual(REFUSED);
  });

  it("follows the same copy's own earlier tap, which a person's review may not", async () => {
    const reviewed = await review();
    const copy = await witnessed(diver());
    idOf(await diver().send({ ...copy, status: "not_boarded" }));
    const seen = { observedEvidenceIds: [clientRollCallEvidenceId(TAP)] };
    expect(await check({ ...copy, ...seen })).toMatchObject({ ok: true });
    expect(await check({ ...reviewed, ...seen })).toStrictEqual(REFUSED);
  });

  it("is refused while a changed boat still owes this diver a live recount", async () => {
    idOf(await diver().send(await witnessed(diver())));
    const [other] = await ctx.db
      .insert(boats)
      .values({ shopId: boat.shopId, name: "Replacement", capacity: 200 })
      .returning();
    const moved = await editTripSection(ctx.db, boat.shopId, boat.tripId, { boatId: other?.id });
    expect(moved).toMatchObject({ ok: true });
    expect(await check({})).toStrictEqual(REFUSED);
    expect(await check(await offlineTap())).toStrictEqual(REFUSED);
    expect(await check(await recount())).toMatchObject({ ok: true, liveRecountVerified: true });
  });

  it("is refused when the trip's next day began before it was sent", async () => {
    await firstOfTwoDays();
    const tap = await offlineTap();
    expect(await check(tap)).toMatchObject({ ok: true });
    advanceClock(DAY);
    expect(await check(tap)).toStrictEqual(REFUSED);
  });
});

describe("a live recount", () => {
  it("counts as one only under a proof of what stands now", async () => {
    const said = await recount();
    expect(await check(said)).toStrictEqual({
      ok: true,
      witness: null,
      liveRecountVerified: true,
    });
    expect(await check({})).toStrictEqual({ ok: true, witness: null, liveRecountVerified: false });
    idOf(await diver().send({ status: "not_boarded" }));
    expect(await check(said)).toStrictEqual(REFUSED);
    expect(await check(await recount())).toMatchObject({ ok: true, liveRecountVerified: true });
  });

  it("is refused for another day, copy, meeting or seat, or a diver nobody confirmed", async () => {
    const said = await recount();
    const proof = said.liveRecountProof;
    for (const broken of [
      { ...said, meetingDay: 1 },
      { ...said, meetingDay: 1, liveRecountProof: { ...proof, meetingDay: 1 } },
      { ...said, liveRecountProof: { ...proof, witness: "x" } },
      { ...said, liveRecountProof: { ...proof, snapshotId: NOBODY } },
    ])
      expect(await check(broken)).toStrictEqual(REFUSED);
    for (const moved of [
      { offlineMeetingGeneration: 99 },
      { offlineAssignmentGeneration: 99 },
      { personId: NOBODY },
      { identityUnconfirmedAt: new Date(nowMs()) },
    ])
      expect(await check(said, moved)).toStrictEqual(REFUSED);
  });
});

describe("a live recount beside the day and the switch", () => {
  it("is refused when the trip's next day began before it was sent", async () => {
    await firstOfTwoDays();
    const said = await recount();
    expect(await check(said)).toMatchObject({ ok: true, liveRecountVerified: true });
    advanceClock(DAY);
    expect(await check(said)).toStrictEqual(REFUSED);
  });

  it("verifies nothing while proofs are off", async () => {
    const said = await recount();
    witnesses(false);
    expect(await check(said)).toStrictEqual({
      ok: true,
      witness: null,
      liveRecountVerified: false,
    });
  });
});

describe("a person's review of a tap that could not sync", () => {
  it("stands for what the reviewer was shown, and nothing more or less", async () => {
    expect(await check(await review())).toMatchObject({ ok: true, liveRecountVerified: true });
    const marked = evidence(idOf(await diver().send({ status: "not_boarded" })));
    const said = await review();
    expect(await check({ ...said, observedEvidenceIds: [marked.toUpperCase()] })).toMatchObject({
      ok: true,
    });
    expect(await check(said)).toStrictEqual(REFUSED);
    expect(await check({ ...said, observedEvidenceIds: [] })).toStrictEqual(REFUSED);
    expect(await check({ ...said, observedEvidenceIds: [evidence(NOBODY)] })).toStrictEqual(
      REFUSED,
    );
    expect(await check({ ...said, observedEvidenceIds: [marked, evidence(NOBODY)] })).toStrictEqual(
      REFUSED,
    );
  });

  it("is refused once somebody counted this diver after the page was drawn", async () => {
    const said = await review();
    const marked = evidence(idOf(await diver().send({ status: "not_boarded" })));
    expect(await check(said)).toStrictEqual(REFUSED);
    expect(await check({ ...said, observedEvidenceIds: [marked] })).toStrictEqual(REFUSED);
  });

  it("is refused when the trip's next day began before it was sent", async () => {
    await firstOfTwoDays();
    const said = await review();
    expect(await check(said)).toMatchObject({ ok: true });
    advanceClock(DAY);
    expect(await check(said)).toStrictEqual(REFUSED);
  });

  it("is refused without the original tap's own proof, or for somebody else", async () => {
    const said = await review();
    for (const broken of [
      { reviewOriginalWitness: undefined },
      { reviewOriginalSnapshotId: NOBODY },
      { reviewOriginalMeetingDay: 1 },
    ])
      expect(await check({ ...said, ...broken })).toStrictEqual(REFUSED);
    expect(await check(said, { personId: NOBODY })).toStrictEqual(REFUSED);
    witnesses(false);
    expect(await check(said)).toStrictEqual(REFUSED);
  });
});
