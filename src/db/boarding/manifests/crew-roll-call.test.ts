import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookings, crewMarks, peopleWithRemoved, tripAssignments } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { NOBODY, rollCallScenes } from "@/test/roll-call-scenes";
import { insertTripAssignment } from "@/test/rows";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));
vi.mock("@/lib/time/clock", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/time/clock")>();
  return { ...real, nowDate: vi.fn(real.nowDate), nowMs: vi.fn(real.nowMs) };
});

const ctx = fileScopedShopContext();
const { boat, sceneOf, offline, idOf, setTrip, cancelled, releaseSeat, witnessed } =
  rollCallScenes(ctx);
const crew = () => sceneOf(ctx.db, "crew");

const witnesses = (on: boolean) => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", on ? "1" : "");
beforeEach(() => witnesses(false));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(nowMs).mockReset();
  vi.mocked(nowDate).mockReset();
});

const marks = () =>
  ctx.db.select().from(crewMarks).where(eq(crewMarks.tripId, boat.tripId)).orderBy(crewMarks.seq);
const lastMark = async () => (await marks()).at(-1);

async function fenceHeld() {
  const held = await ctx.db.execute<{ mode: string }>(
    sql`select mode from pg_locks where locktype = 'advisory' and classid::bigint = (hashtext('boarding_certification_evidence')::bigint & 4294967295)`,
  );
  return held.rows.map((row) => row.mode);
}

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

describe("who a crew mark may be about", () => {
  it("refuses a trip that is gone, a checkpoint it lacks and a person not on it", async () => {
    expect(await crew().send({ checkpoint: "after_dive_9" })).toStrictEqual({
      ok: false,
      reason: "invalid_checkpoint",
    });
    expect(await crew().send({}, { id: NOBODY })).toStrictEqual({
      ok: false,
      reason: "crew_not_assigned",
    });
    await setTrip(ctx.db, { deletedAt: nowDate() });
    expect(await crew().send()).toStrictEqual({ ok: false, reason: "trip_unavailable" });
    expect(await marks()).toEqual([]);
  });

  it("takes an offline tap made before the cancel, and none made after it", async () => {
    await setTrip(ctx.db, cancelled(8));
    expect(await crew().send(offline)).toStrictEqual({ ok: false, reason: "trip_unavailable" });
    await setTrip(ctx.db, cancelled(3));
    expect(await crew().send({ occurredAt: offline.occurredAt })).toStrictEqual({
      ok: false,
      reason: "trip_unavailable",
    });
    expect(await crew().send(offline)).toMatchObject({ ok: true });
  });
});

describe("crew left ashore", () => {
  const rostered = () =>
    and(eq(tripAssignments.tripId, boat.tripId), eq(tripAssignments.personId, boat.crewId));
  beforeEach(async () => {
    await ctx.db
      .update(tripAssignments)
      .set({
        trainingPlanInstructorPersonId: boat.crewId,
        trainingPlanByPersonId: boat.ownerId,
        trainingPlanAt: nowDate(),
      })
      .where(rostered());
  });
  const planStands = async () =>
    (await ctx.db.select().from(tripAssignments).where(rostered()))[0]
      ?.trainingPlanInstructorPersonId === boat.crewId;

  it("takes the erasure fence whole and voids the plans they were named on", async () => {
    idOf(await crew().send({ status: "not_boarded" }));
    expect(await fenceHeld()).toEqual(["ExclusiveLock"]);
    expect(await planStands()).toBe(false);
  });

  it("is a departure mark, never one after a dive", async () => {
    idOf(await crew().send({ status: "not_boarded", checkpoint: "after_dive_1" }));
    expect(await fenceHeld()).toEqual([]);
    expect(await planStands()).toBe(true);
  });

  it("is not a boarding, which shares the fence", async () => {
    idOf(await crew().send());
    expect(await fenceHeld()).toEqual(["ShareLock"]);
    expect(await planStands()).toBe(true);
  });
});

describe("the credentials a boarding keeps", () => {
  it("dates them from the first read to the last", async () => {
    everyReadingMoves(1_000);
    idOf(await crew().send());
    const mark = await lastMark();
    expect(mark?.credentialSnapshot).not.toBeNull();
    expect(mark?.credentialSnapshotCapturedAt?.getTime()).toBeGreaterThan(
      mark?.credentialSnapshotStartedAt?.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  it("keeps them when the clock has not moved", async () => {
    idOf(await crew().send());
    expect(await lastMark()).toMatchObject({
      credentialSnapshot: expect.anything(),
      credentialSnapshotCapturedAt: nowDate(),
    });
  });

  it("drops them, and keeps the count, when the clock runs backwards", async () => {
    everyReadingMoves(-1_000);
    idOf(await crew().send());
    expect(await lastMark()).toMatchObject({
      status: "boarded",
      credentialSnapshot: null,
      credentialSnapshotStartedAt: null,
      credentialSnapshotCapturedAt: null,
    });
  });

  it("keeps none for a person who was erased, nor after a dive", async () => {
    idOf(await crew().send({ checkpoint: "after_dive_1" }));
    expect(await lastMark()).toMatchObject({
      credentialSnapshot: null,
      credentialSnapshotStartedAt: null,
    });
    await ctx.db
      .update(peopleWithRemoved)
      .set({ anonymizedAt: nowDate(), deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, boat.crewId));
    idOf(await crew().send());
    expect(await lastMark()).toMatchObject({
      checkpoint: "departure",
      credentialSnapshot: null,
      credentialSnapshotStartedAt: null,
    });
  });
});

describe("a seat the crew member also holds", () => {
  const seatStatus = async () =>
    (
      await ctx.db
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.id, boat.bookingId))
    )[0]?.status;

  it("comes back when they sail", async () => {
    await releaseSeat(crew());
    idOf(await crew().send());
    expect(await seatStatus()).toBe("booked");
  });

  it("stays released when they are left ashore or the count is undone", async () => {
    await releaseSeat(crew());
    idOf(await crew().send({ status: "not_boarded" }));
    idOf(await crew().send({ status: "cleared" }));
    expect(await seatStatus()).toBe("no_show");
  });
});

describe("the proof an offline crew tap carries", () => {
  beforeEach(() => witnesses(true));
  const review = { ok: false, reason: "review_required" };

  it("is kept with the mark", async () => {
    const tap = await witnessed(crew());
    idOf(await crew().send(tap));
    const [rostered] = await ctx.db
      .select({ incarnation: tripAssignments.offlineIncarnation })
      .from(tripAssignments)
      .where(
        and(eq(tripAssignments.tripId, boat.tripId), eq(tripAssignments.personId, boat.crewId)),
      );
    expect(await lastMark()).toMatchObject({
      offlineCrewAssignmentId: rostered?.incarnation,
      offlineMeetingGeneration: expect.any(Number),
      captureContext: { offlineSnapshotId: tap.offlineSnapshotId, offlineWitnessFrontier: [] },
    });
  });

  it("is not asked for, nor kept, while witnesses are off", async () => {
    witnesses(false);
    idOf(await crew().send(offline));
    expect(await lastMark()).toMatchObject({
      offlineCrewAssignmentId: null,
      offlineMeetingGeneration: null,
    });
  });

  it("must be whole and must verify", async () => {
    const tap = await witnessed(crew());
    for (const broken of [
      { offlineSnapshotId: undefined },
      { meetingDay: undefined },
      { rollCallWitness: undefined },
      { rollCallWitness: "x" },
    ])
      expect(await crew().send({ ...tap, ...broken })).toStrictEqual(review);
    expect(await marks()).toEqual([]);
  });

  it("goes to review once the marks it was saved with have changed", async () => {
    const tap = await witnessed(crew());
    idOf(await crew().send({ status: "not_boarded" }));
    expect(await crew().send(tap)).toStrictEqual(review);
  });

  it("answers a resend with the mark already stored", async () => {
    const tap = await witnessed(crew());
    const eventId = idOf(await crew().send(tap));
    expect(await crew().send(tap)).toStrictEqual({ ok: true, eventId, duplicate: true });
  });

  it("reviews a resend whose mark was made under an earlier rostering", async () => {
    idOf(await crew().send(await witnessed(crew())));
    await ctx.db
      .delete(tripAssignments)
      .where(
        and(eq(tripAssignments.tripId, boat.tripId), eq(tripAssignments.personId, boat.crewId)),
      );
    await insertTripAssignment(ctx.db, {
      shopId: boat.shopId,
      tripId: boat.tripId,
      personId: boat.crewId,
    });
    expect(await crew().send(await witnessed(crew()))).toStrictEqual(review);
  });

  it("reviews a resend whose mark was made for an earlier meeting", async () => {
    idOf(await crew().send(await witnessed(crew())));
    await setTrip(ctx.db, { offlineMeetingGeneration: 99 });
    expect(await crew().send(await witnessed(crew()))).toStrictEqual(review);
  });
});

describe("a live crew tap", () => {
  it("keeps the rostering it was made under", async () => {
    idOf(await crew().send());
    expect(await lastMark()).toMatchObject({
      offlineCrewAssignmentId: expect.any(String),
      occurredAt: new Date(nowMs()),
    });
  });

  it("is refused when its recount proof does not verify, and taken when it does", async () => {
    witnesses(true);
    const { offlineSnapshotId: snapshotId, rollCallWitness, meetingDay } = await witnessed(crew());
    const proof = (witness: string) => ({ liveRecountProof: { snapshotId, witness, meetingDay } });
    expect(await crew().send(proof("x"))).toStrictEqual({ ok: false, reason: "review_required" });
    idOf(await crew().send(proof(rollCallWitness)));
    expect((await lastMark())?.captureContext).toMatchObject({ liveRecountVerified: true });
  });

  it("claims no recount without a proof", async () => {
    witnesses(true);
    idOf(await crew().send());
    expect((await lastMark())?.captureContext).not.toHaveProperty("liveRecountVerified");
  });
});

describe("a sentence typed about a crew member", () => {
  const AFTER = "after_dive_1";
  const tap = async (status: "boarded" | "not_boarded" | "cleared", note?: string) => {
    const before = await lastMark();
    idOf(
      await crew().send({
        status,
        checkpoint: AFTER,
        note,
        observedEvidenceIds: before ? [`server:${before.id}`] : [],
        reconcilesEvidence: status === "cleared",
      }),
    );
    return (await lastMark())?.note;
  };
  const LADDER = "Seen at the ladder";

  it("is kept while they stand as not back aboard, and dropped otherwise", async () => {
    expect(await tap("boarded", LADDER)).toBeNull();
    await tap("not_boarded");
    expect(await tap("boarded", LADDER)).toBe(LADDER);
    expect(await tap("boarded", LADDER)).toBeNull();
  });

  it("is dropped once the count before it was undone", async () => {
    await tap("not_boarded");
    expect(await tap("cleared", LADDER)).toBe(LADDER);
    expect(await tap("boarded", LADDER)).toBeNull();
  });
});

describe("somebody whose earlier count was made for another meeting", () => {
  it.each(["crew", "diver"] as const)(
    "needs a fresh count: a saved copy cannot give the %s one",
    async (kind) => {
      witnesses(true);
      const scene = sceneOf(ctx.db, kind);
      const tap = await witnessed(scene);
      const subject =
        kind === "crew"
          ? { subjectKind: "crew" as const, crewPersonId: boat.crewId }
          : { bookingId: boat.bookingId };
      await seedRollCallEvidence(ctx.db, {
        shopId: boat.shopId,
        tripId: boat.tripId,
        recordedByPersonId: boat.ownerId,
        ...subject,
        status: "boarded",
        source: "offline",
        offlineMeetingGeneration: 41,
        occurredAt: nowDate(),
      });
      expect(await scene.send(tap)).toStrictEqual({ ok: false, reason: "review_required" });
      expect(await scene.send(await witnessed(scene))).toStrictEqual({
        ok: false,
        reason: "review_required",
      });
    },
  );
});
