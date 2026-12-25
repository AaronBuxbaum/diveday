import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import { boats, bookings, offlineReviewRefusals, seatMarks, tripAssignments } from "@/db/schema";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { NOBODY, rollCallScenes, TAP } from "@/test/roll-call-scenes";
import { recordRollCall } from "./roll-call";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));
vi.mock("@/lib/time/clock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/time/clock")>();
  return { ...real, nowDate: vi.fn(real.nowDate), nowMs: vi.fn(real.nowMs) };
});

const ctx = fileScopedShopContext();
const { boat, sceneOf, offline, idOf, setTrip, block, witnessed } = rollCallScenes(ctx);
const diver = () => sceneOf(ctx.db, "diver");

const witnesses = (on: boolean) => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", on ? "1" : "");
beforeEach(() => witnesses(false));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(nowMs).mockReset();
  vi.mocked(nowDate).mockReset();
});

type SeatMark = Parameters<typeof recordRollCall>[1];
const seatMark = (over: Partial<SeatMark> = {}) =>
  recordRollCall(ctx.db, {
    shopId: boat.shopId,
    tripId: boat.tripId,
    bookingId: boat.bookingId,
    recordedByPersonId: boat.ownerId,
    status: "boarded",
    ...over,
  });

const marks = () =>
  ctx.db.select().from(seatMarks).where(eq(seatMarks.tripId, boat.tripId)).orderBy(seatMarks.seq);
const lastMark = async () => (await marks()).at(-1);
const setSeat = (values: Partial<typeof bookings.$inferInsert>) =>
  ctx.db.update(bookings).set(values).where(eq(bookings.id, boat.bookingId));
const refusedIds = async () =>
  (await ctx.db.select().from(offlineReviewRefusals)).map((row) => row.clientEventId);

/** Every reading of the clock is `ms` past the one before it. */
function everyReadingMoves(ms: number) {
  let instant = nowMs();
  const next = () => {
    instant += ms;
    return instant;
  };
  vi.mocked(nowMs).mockImplementation(next);
  vi.mocked(nowDate).mockImplementation(() => new Date(next()));
}

/** A person confirming, on a fresh page, a mark the device could not sync. */
async function confirmation(): Promise<Partial<SeatMark>> {
  const { offlineSnapshotId, rollCallWitness, meetingDay } = await witnessed(diver());
  return {
    clientEventId: TAP,
    meetingDay,
    observedEvidenceIds: [],
    reconcilesEvidence: true,
    offlineSnapshotId,
    reviewWitness: rollCallWitness,
    reviewOriginalWitness: rollCallWitness,
    reviewOriginalSnapshotId: offlineSnapshotId,
    reviewOriginalMeetingDay: meetingDay,
  };
}

describe("a live review confirmation", () => {
  beforeEach(() => witnesses(true));
  const refused = { ok: false, reason: "review_required", notApplied: true };

  it("becomes one live mark, however often it is sent", async () => {
    const confirm = await confirmation();
    const eventId = idOf(await seatMark(confirm));
    expect(await lastMark()).toMatchObject({ source: "live", status: "boarded" });
    expect((await lastMark())?.captureContext).not.toHaveProperty("offlineSnapshotId");
    expect(await seatMark(confirm)).toStrictEqual({ ok: true, eventId, duplicate: true });
    expect(await refusedIds()).toEqual([]);
  });

  it("holds the erasure fence even when nobody boards", async () => {
    idOf(await seatMark({ ...(await confirmation()), status: "not_boarded" }));
    const held = await ctx.db.execute<{ mode: string }>(
      sql`select mode from pg_locks where locktype = 'advisory' and classid::bigint = (hashtext('boarding_certification_evidence')::bigint & 4294967295)`,
    );
    expect(held.rows.map((row) => row.mode)).toEqual(["ShareLock"]);
  });

  it("that was refused stays refused under its id", async () => {
    const confirm = await confirmation();
    await setTrip(ctx.db, { offlineMeetingGeneration: 99 });
    expect(await seatMark(confirm)).toStrictEqual(refused);
    expect(await refusedIds()).toEqual([TAP]);
    expect(await seatMark({ ...(await confirmation()) })).toStrictEqual(refused);
    expect(await marks()).toEqual([]);
  });

  it("is refused when it comes offline or without its fresh proof", async () => {
    const confirm = await confirmation();
    for (const broken of [{ source: "offline" as const }, { reviewWitness: undefined }]) {
      const clientEventId = crypto.randomUUID();
      expect(
        await seatMark({
          ...confirm,
          offlineSnapshotSavedAt: nowDate(),
          rollCallWitness: confirm.reviewWitness,
          ...broken,
          clientEventId,
        }),
      ).toStrictEqual(refused);
      expect(await refusedIds()).toContain(clientEventId);
    }
    expect(await marks()).toEqual([]);
  });

  it("is refused with only part of its original proof, whichever part that is", async () => {
    const confirm = await confirmation();
    for (const part of [
      "reviewOriginalWitness",
      "reviewOriginalSnapshotId",
      "reviewOriginalMeetingDay",
    ] as const) {
      expect(
        await seatMark({ clientEventId: crypto.randomUUID(), [part]: confirm[part] }),
      ).toStrictEqual(refused);
    }
    expect(await marks()).toEqual([]);
  });

  it("is refused where this shop's devices carry no proofs", async () => {
    const confirm = await confirmation();
    witnesses(false);
    expect(await seatMark(confirm)).toStrictEqual(refused);
    expect(await marks()).toEqual([]);
  });

  it("without an id is refused with nothing to remember it by", async () => {
    expect(await seatMark({ ...(await confirmation()), clientEventId: undefined })).toStrictEqual({
      ok: false,
      reason: "review_required",
    });
    expect(await refusedIds()).toEqual([]);
  });

  it("leaves an id another mark holds to that mark", async () => {
    const confirm = await confirmation();
    idOf(await seatMark(confirm));
    expect(await seatMark({ ...confirm, status: "not_boarded" })).toStrictEqual({
      ok: false,
      reason: "client_event_conflict",
    });
    expect(await refusedIds()).toEqual([]);
  });

  it("is the only refusal that spends an id", async () => {
    expect(await seatMark({ clientEventId: TAP, checkpoint: "after_dive_9" })).toStrictEqual({
      ok: false,
      reason: "invalid_checkpoint",
    });
    expect(await refusedIds()).toEqual([]);
    expect(await seatMark({ clientEventId: TAP })).toMatchObject({ ok: true });
  });
});

describe("a resend under a fresh proof", () => {
  it("goes to review when the seat was given to somebody else between", async () => {
    witnesses(true);
    idOf(await diver().send(await witnessed(diver())));
    await setSeat({ offlineAssignmentGeneration: 41 });
    expect(await diver().send(await witnessed(diver()))).toStrictEqual({
      ok: false,
      reason: "review_required",
    });
    expect(await marks()).toHaveLength(1);
  });
});

describe("a physical-only observation", () => {
  it("counts a blocked diver aboard, and says that is all it is", async () => {
    await block(ctx.db);
    expect(await seatMark()).toStrictEqual({ ok: false, reason: "not_ready" });
    idOf(await seatMark({ physicalPresenceOnly: true }));
    expect(await lastMark()).toMatchObject({
      readinessStatus: "blocked",
      captureContext: { physicalPresenceOnly: true },
    });
  });

  it("is only for counting aboard at the dock", async () => {
    for (const elsewhere of [
      { status: "not_boarded" as const },
      { checkpoint: "after_dive_1" as const },
    ])
      expect(await seatMark({ physicalPresenceOnly: true, ...elsewhere })).toStrictEqual({
        ok: false,
        reason: "booking_unavailable",
      });
    expect(await marks()).toEqual([]);
  });

  it("is refused for a seat the desk released", async () => {
    await setSeat({ status: "no_show" });
    expect(await seatMark({ physicalPresenceOnly: true })).toStrictEqual({
      ok: false,
      reason: "booking_unavailable",
    });
  });
});

describe("a seat the desk turned away", () => {
  beforeEach(async () => {
    await setSeat({ status: "no_show", turnedAwayAt: nowDate() });
  });

  const sellToAWalkIn = async () => {
    const sold = await createBooking(ctx.db, {
      actor: "staff",
      shopId: boat.shopId,
      tripId: boat.tripId,
      fullName: "Walk In",
      email: "walk.in@example.com",
    });
    expect(sold).toMatchObject({ ok: true });
  };

  it("boards again while the boat has room", async () => {
    expect(await seatMark()).toMatchObject({ ok: true });
  });

  it("is not the crew's to take back when the crew and the walk-in fill the boat", async () => {
    await sellToAWalkIn();
    const crew = await ctx.db
      .select({ personId: tripAssignments.personId })
      .from(tripAssignments)
      .where(eq(tripAssignments.tripId, boat.tripId));
    expect(crew.length).toBeGreaterThan(0);
    const [hull] = await ctx.db
      .insert(boats)
      .values({ shopId: boat.shopId, name: "Small Boat", capacity: crew.length + 1 })
      .returning();
    await setTrip(ctx.db, { boatId: hull?.id });
    expect(await seatMark()).toStrictEqual({ ok: false, reason: "boat_full" });
  });

  it("is not the crew's to take back once it was sold", async () => {
    await sellToAWalkIn();
    await setTrip(ctx.db, { capacity: 1 });
    expect(await seatMark()).toStrictEqual({ ok: false, reason: "boat_full" });
    expect(await marks()).toEqual([]);
  });
});

it("boards a diver whose seat still stands on a boat since made too small", async () => {
  const other = await createBooking(ctx.db, {
    actor: "staff",
    shopId: boat.shopId,
    tripId: boat.tripId,
    fullName: "Walk In",
    email: "walk.in@example.com",
  });
  expect(other).toMatchObject({ ok: true });
  await setTrip(ctx.db, { capacity: 1 });
  expect(await seatMark()).toMatchObject({ ok: true });
});

describe("the cards a boarding keeps", () => {
  it("dates them from the first read to the last", async () => {
    everyReadingMoves(1_000);
    idOf(await seatMark());
    const mark = await lastMark();
    expect(mark?.certificationSnapshot).not.toBeNull();
    expect(mark?.certificationSnapshotCapturedAt?.getTime()).toBeGreaterThan(
      mark?.certificationSnapshotStartedAt?.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  it("never ends them before they start", async () => {
    everyReadingMoves(-1_000);
    idOf(await seatMark());
    const mark = await lastMark();
    expect(mark?.certificationSnapshot).not.toBeNull();
    expect(mark?.certificationSnapshotStartedAt).not.toBeNull();
    expect(mark?.certificationSnapshotCapturedAt).toEqual(mark?.certificationSnapshotStartedAt);
  });

  it("keeps none while the diver's identity is unconfirmed, nor after a dive", async () => {
    idOf(await seatMark({ checkpoint: "after_dive_1" }));
    expect(await lastMark()).toMatchObject({
      certificationSnapshot: null,
      certificationSnapshotStartedAt: null,
    });
    await setSeat({ identityUnconfirmedAt: nowDate() });
    idOf(await seatMark({ physicalPresenceOnly: true }));
    expect(await lastMark()).toMatchObject({
      checkpoint: "departure",
      certificationSnapshot: null,
      certificationSnapshotStartedAt: null,
    });
  });
});

describe("a mark stored before witnesses", () => {
  it("is reviewed on resend, even once the seat is cancelled", async () => {
    idOf(await diver().send(offline));
    witnesses(true);
    await setSeat({ status: "cancelled" });
    expect(await diver().send(offline)).toStrictEqual({ ok: false, reason: "review_required" });
  });
});

describe("a live mark", () => {
  it("keeps no saved-copy time", async () => {
    idOf(await seatMark({ offlineSnapshotSavedAt: nowDate() }));
    expect((await lastMark())?.offlineSnapshotSavedAt).toBeNull();
  });
});

describe("a seat that is not on this boat", () => {
  it("is refused", async () => {
    expect(await seatMark({ tripId: NOBODY })).toStrictEqual({
      ok: false,
      reason: "booking_unavailable",
    });
    expect(await seatMark({ bookingId: NOBODY })).toStrictEqual({
      ok: false,
      reason: "booking_unavailable",
    });
  });
});
