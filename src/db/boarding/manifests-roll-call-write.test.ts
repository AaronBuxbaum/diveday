import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, rollCallEventsBothSubjects, tripScheduleDays } from "@/db/schema";
import { canonicalRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { nowMs } from "@/lib/time/clock";
import { appDb } from "@/test/app-db";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { MINUTE, rollCallScenes, TAP } from "@/test/roll-call-scenes";
import { type RollCallSide, writeRollCallMark } from "./manifests/roll-call-write";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const ctx = fileScopedShopContext();
const { boat, sceneOf, offline, idOf, setTrip, releaseSeat, witnessed } = rollCallScenes(ctx);

const witnesses = (on: boolean) => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", on ? "1" : "");
beforeEach(() => witnesses(false));
afterEach(() => vi.unstubAllEnvs());

const marks = () =>
  ctx.db
    .select()
    .from(rollCallEventsBothSubjects)
    .where(eq(rollCallEventsBothSubjects.tripId, boat.tripId))
    .orderBy(rollCallEventsBothSubjects.seq);

const seen = (id: string) => canonicalRollCallEvidenceId({ id, clientEventId: null });

const lastMark = async () => (await marks()).at(-1);

async function twoDays() {
  const day = 24 * 60 * MINUTE;
  await ctx.db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, boat.tripId));
  await ctx.db.insert(tripScheduleDays).values(
    [1, 2].map((dayNumber) => ({
      tripId: boat.tripId,
      dayNumber,
      startsAt: new Date(nowMs() + (dayNumber - 2) * day - 60 * MINUTE),
      endsAt: new Date(nowMs() + (dayNumber - 2) * day + 60 * MINUTE),
    })),
  );
}

/** The hold this transaction has on the shop's erasure fence. */
async function fenceHeld() {
  const held = await ctx.db.execute<{ mode: string }>(
    sql`select mode from pg_locks where locktype = 'advisory' and classid::bigint = (hashtext('boarding_certification_evidence')::bigint & 4294967295) order by mode`,
  );
  return held.rows.map((row) => row.mode);
}

for (const kind of ["diver", "crew"] as const) {
  describe(`the shared roll call write, for ${kind}`, () => {
    const at = () => sceneOf(ctx.db, kind);

    it("answers with the event and nothing else", async () => {
      expect(await at().send()).toStrictEqual({ ok: true, eventId: (await lastMark())?.id });
    });

    it("lets a later day's count answer an earlier day's missing mark", async () => {
      await twoDays();
      const missing = idOf(
        await at().send({ status: "not_boarded", checkpoint: "after_dive_1", meetingDay: 0 }),
      );
      idOf(
        await at().send({
          checkpoint: "after_dive_1",
          meetingDay: 1,
          observedEvidenceIds: [seen(missing)],
        }),
      );
      expect(
        (await marks()).map((row) => [row.meetingDay, row.statementStatus, row.status]),
      ).toEqual([
        [0, "not_boarded", "cleared"],
        [1, "boarded", "boarded"],
      ]);
    });

    it("takes the first of two meeting days and refuses a day before it", async () => {
      await twoDays();
      expect(await at().send({ meetingDay: -1 })).toEqual({
        ok: false,
        reason: "invalid_checkpoint",
      });
      expect(await at().send({ meetingDay: 0 })).toMatchObject({ ok: true });
    });

    it("refuses an undo that saw nothing to undo", async () => {
      expect(await at().send({ status: "cleared", observedEvidenceIds: [] })).toEqual({
        ok: false,
        reason: "retraction_superseded",
      });
    });

    it("clears what a reconciliation saw without naming one mark", async () => {
      const first = idOf(await at().send());
      idOf(
        await at().send({
          status: "cleared",
          observedEvidenceIds: [seen(first)],
          reconcilesEvidence: true,
        }),
      );
      expect(await lastMark()).toMatchObject({
        status: "cleared",
        retractsEventId: null,
        observedEvidenceIds: [seen(first)],
        reconcilesEvidence: true,
      });
    });

    it("holds the erasure fence for a note, and not for a bare count", async () => {
      idOf(await at().send({ checkpoint: "after_dive_1" }));
      expect(await fenceHeld()).toEqual([]);
      idOf(
        await at().send({ status: "not_boarded", checkpoint: "after_dive_1", note: "At the line" }),
      );
      expect(await fenceHeld()).toEqual(["ShareLock"]);
    });

    it("holds the erasure fence while a boarding keeps its cards", async () => {
      idOf(await at().send());
      expect(await fenceHeld()).toEqual(["ShareLock"]);
    });

    it("refuses a live tap once the trip is cancelled, whenever it says it was made", async () => {
      await setTrip(ctx.db, { status: "cancelled", cancelledAt: new Date(nowMs() - 3 * MINUTE) });
      expect(await at().send({ occurredAt: new Date(nowMs() - 5 * MINUTE) })).toMatchObject({
        ok: false,
      });
    });

    it("does not take back a released seat when the count is undone", async () => {
      await releaseSeat(at());
      idOf(await at().send({ status: "cleared" }));
      expect(await at().send({ status: "not_boarded" })).toMatchObject({ ok: true });
      const [seat] = await ctx.db
        .select({ status: bookings.status })
        .from(bookings)
        .where(eq(bookings.id, boat.bookingId));
      expect(seat?.status).toBe("no_show");
    });

    it("keeps no snapshot id from a tap no witness vouched for", async () => {
      const { offlineSnapshotId, offlineErasureEpochToken } = await (async () => {
        witnesses(true);
        const saved = await witnessed(at());
        witnesses(false);
        return saved;
      })();
      idOf(await at().send({ ...offline, offlineSnapshotId, offlineErasureEpochToken }));
      expect((await lastMark())?.captureContext).not.toHaveProperty("offlineSnapshotId");
    });

    it("calls an id reused for another status a conflict while witnesses are on", async () => {
      witnesses(true);
      const tap = await witnessed(at());
      idOf(await at().send(tap));
      expect(await at().send({ ...tap, status: "not_boarded" })).toEqual({
        ok: false,
        reason: "client_event_conflict",
      });
    });

    it("answers a live tap sent twice under one id as the same mark", async () => {
      witnesses(true);
      const first = idOf(await at().send({ clientEventId: TAP }));
      expect(await at().send({ clientEventId: TAP })).toEqual({
        ok: true,
        eventId: first,
        duplicate: true,
      });
    });

    it("reviews a resend whose stored mark was captured at another meeting", async () => {
      witnesses(true);
      idOf(await at().send(await witnessed(at())));
      await setTrip(ctx.db, { offlineMeetingGeneration: 99 });
      expect(await at().send(await witnessed(at()))).toEqual({
        ok: false,
        reason: "review_required",
      });
      expect(await marks()).toHaveLength(1);
    });

    it("records a live recount only when its proof verifies", async () => {
      witnesses(true);
      const { offlineSnapshotId, rollCallWitness, meetingDay } = await witnessed(at());
      idOf(
        await at().send({
          liveRecountProof: { snapshotId: offlineSnapshotId, witness: rollCallWitness, meetingDay },
          observedEvidenceIds: [],
        }),
      );
      expect(await lastMark()).toMatchObject({
        meetingDay,
        captureContext: { liveRecountVerified: true, meetingDay },
      });
    });

    it("never calls an offline tap a live recount", async () => {
      witnesses(true);
      const tap = await witnessed(at());
      idOf(
        await at().send({
          ...tap,
          liveRecountProof: {
            snapshotId: tap.offlineSnapshotId,
            witness: tap.rollCallWitness,
            meetingDay: tap.meetingDay,
          },
        }),
      );
      expect((await lastMark())?.captureContext).not.toHaveProperty("liveRecountVerified");
    });

    it("does not call a tap a recount while witnesses are off", async () => {
      idOf(await at().send({ liveRecountProof: { snapshotId: TAP, witness: "x", meetingDay: 0 } }));
      expect((await lastMark())?.captureContext).not.toHaveProperty("liveRecountVerified");
    });

    it("keeps an ordinary mark free of the physical-presence flag", async () => {
      idOf(await at().send());
      expect((await lastMark())?.captureContext).not.toHaveProperty("physicalPresenceOnly");
    });
  });
}

describe("the replay question", () => {
  type Tap = Parameters<ReturnType<typeof sceneOf>["send"]>[0];
  const post = (lock: (inside: AppDb) => Promise<unknown>) => {
    const side: RollCallSide<
      Parameters<typeof writeRollCallMark>[1] & { bookingId: string },
      "booking_unavailable"
    > = {
      kind: "seat",
      subjectOf: () => ({ bookingId: boat.bookingId }),
      evidenceLock: () => null,
      reviewsUnwitnessedReplay: true,
      lock: async (tx) => {
        await lock(appDb(tx));
        return async () => ({ ok: false, reason: "booking_unavailable" });
      },
    };
    return writeRollCallMark(
      ctx.db,
      {
        ...offline,
        shopId: boat.shopId,
        tripId: boat.tripId,
        bookingId: boat.bookingId,
        recordedByPersonId: boat.ownerId,
        status: "boarded",
      },
      side,
    );
  };
  const tap: Tap = offline;

  it("is answered without waiting for the departure", async () => {
    const eventId = idOf(await sceneOf(ctx.db, "diver").send(tap));
    const lock = vi.fn(async () => {});
    expect(await post(lock)).toEqual({ ok: true, eventId, duplicate: true });
    expect(lock).not.toHaveBeenCalled();
  });

  it("is asked again once the departure is held", async () => {
    let eventId = "";
    const answer = await post(async (inside) => {
      eventId = idOf(await sceneOf(inside, "diver").send(tap));
    });
    expect(answer).toEqual({ ok: true, eventId, duplicate: true });
  });
});
