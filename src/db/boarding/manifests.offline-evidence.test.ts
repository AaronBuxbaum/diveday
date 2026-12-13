import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { rollCallEventsBothSubjects, tripAssignments } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { log } from "@/lib/platform/log";
import { nowDate, nowMs } from "@/lib/time/clock";
import {
  clearAnswers,
  manifestContext,
} from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { subscribeManifestEvents } from "./manifest-events";
import { getTripManifest, recordRollCall } from "./manifests";
import { capturedBasis } from "./manifests.test-support";
import { crewSubject } from "./roll-call-subject";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

/**
 * Every test here shares the file's one seeded database, each in a rolled-back
 * transaction, including the same-transaction append-order tests: their `created_at` comes from the
 * pinned application clock, so a pair
 * ties on it by construction and `seq` orders it. Both halves are asserted.
 */
describe("trip manifest and roll call (in-memory PGlite)", () => {
  it("applies an offline retry once and retains delayed opposing evidence as a conflict", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    const now = nowMs();
    const offlineInput = {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      status: "boarded" as const,
      checkpoint: "after_dive_1" as const,
      source: "offline" as const,
      clientEventId: "11111111-1111-4111-8111-111111111111",
      offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
      occurredAt: new Date(now - 60 * 60 * 1000),
    };
    const first = await recordRollCall(db, offlineInput);
    const duplicate = await recordRollCall(db, offlineInput);
    expect(first).toMatchObject({ ok: true });
    expect(duplicate).toMatchObject({ ok: true, duplicate: true });
    expect(
      (await db.select().from(rollCallEventsBothSubjects)).filter(
        (event) => event.clientEventId === offlineInput.clientEventId,
      ),
    ).toHaveLength(1);

    await recordRollCall(db, {
      ...offlineInput,
      source: "live",
      clientEventId: undefined,
      offlineSnapshotSavedAt: undefined,
      status: "not_boarded",
      occurredAt: new Date(now - 10 * 60 * 1000),
    });
    await expect(
      recordRollCall(db, {
        ...offlineInput,
        clientEventId: "22222222-2222-4222-8222-222222222222",
        occurredAt: new Date(now - 30 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });
    const shown = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.divers.find(
      (row) => row.bookingId === booking.booking.id,
    );
    expect(shown?.rollCall).toMatchObject({ state: "not_boarded", evidenceConflict: true });
    expect(shown?.rollCallContext?.evidence).toHaveLength(3);
  });

  it("accepts a same-instant correction that observes its prior queued tap", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    const now = nowMs();
    // One instant, two taps. `occurredAt` is millisecond-resolution, and the
    // e2e fleet's frozen clock makes this the normal case rather than the edge.
    const occurredAt = new Date(now - 60 * 60 * 1000);
    const base = {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      checkpoint: "after_dive_1" as const,
      source: "offline" as const,
      offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
      occurredAt,
    };

    // The mistake.
    await expect(
      recordRollCall(db, {
        ...base,
        status: "not_boarded",
        clientEventId: "33333333-3333-4333-8333-333333333333",
      }),
    ).resolves.toMatchObject({ ok: true });
    // The second tap observes its prior queued mark; equal clocks do not
    // establish that relation.
    await expect(
      recordRollCall(db, {
        ...base,
        status: "boarded",
        clientEventId: "44444444-4444-4444-8444-444444444444",
        observedEvidenceIds: ["client:33333333-3333-4333-8333-333333333333"],
        meetingDay: 0,
      }),
    ).resolves.toMatchObject({ ok: true });

    const manifest = await getTripManifest(db, shop.id, reef.id, "after_dive_1");
    expect(
      manifest?.divers.find((diver) => diver.bookingId === booking.booking.id)?.rollCall,
    ).toMatchObject({ state: "boarded" });
  });

  // Exact-target undo preserves concurrent compatible evidence, independent of clocks.
  it("undoes only a named offline diver statement while independent missing evidence remains", async () => {
    vi.mocked(log).mockClear();
    const { db, shop, reef, booking, staff } = await manifestContext();
    const now = nowMs();
    const base = {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      checkpoint: "after_dive_1" as const,
      source: "offline" as const,
      offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
    };
    const mine = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

    await expect(
      recordRollCall(db, {
        ...base,
        status: "not_boarded",
        clientEventId: mine,
        occurredAt: new Date(now - 70 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });

    const other = await recordRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      checkpoint: "after_dive_1",
      status: "not_boarded",
      occurredAt: new Date(now - 65 * 60 * 1000),
    });

    await expect(
      recordRollCall(db, {
        ...base,
        status: "cleared",
        clientEventId: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb",
        retractsClientEventId: mine,
        occurredAt: new Date(now - 60 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(log).not.toHaveBeenCalledWith(
      "manifest.offline_retraction_superseded",
      "warn",
      expect.anything(),
    );
    if (!other.ok) throw new Error("fixture other-device mark refused");
    const retained = await db.select().from(rollCallEventsBothSubjects);
    const target = retained.find((row) => row.clientEventId === mine);
    expect(target?.statementStatus).toBe("not_boarded");
    expect(retained.find((row) => row.retractsEventId === target?.id)?.statementStatus).toBe(
      "cleared",
    );
    expect(retained.find((row) => row.id === other.eventId)?.statementStatus).toBe("not_boarded");
    expect(
      (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.divers.find(
        (diver) => diver.bookingId === booking.booking.id,
      )?.rollCall,
    ).toMatchObject({ state: "not_boarded" });

    const shown = (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.divers.find(
      (row) => row.bookingId === booking.booking.id,
    );
    expect(shown?.rollCallContext?.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: `server:${other.eventId}`, status: "not_boarded" }),
      ]),
    );
    const standing = "cccccccc-3333-4333-8333-cccccccccccc";
    await expect(
      recordRollCall(db, {
        ...base,
        status: "not_boarded",
        clientEventId: standing,
        ...capturedBasis(shown?.rollCallContext),
        occurredAt: new Date(now - 50 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      recordRollCall(db, {
        ...base,
        status: "cleared",
        clientEventId: "dddddddd-4444-4444-8444-dddddddddddd",
        retractsClientEventId: standing,
        observedEvidenceIds: [`client:${standing}`],
        meetingDay: 0,
        occurredAt: new Date(now - 49 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(
      (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.divers.find(
        (diver) => diver.bookingId === booking.booking.id,
      )?.rollCall,
    ).toBeUndefined();
  });

  /**
   * A retraction naming nothing retracts nothing after a dive.
   * Every current control names its target, so a bare `cleared` is a build from
   * before the field or a forged event, and after a dive the statement it could
   * be undoing is somebody's "did not come back". Refused with the code the
   * device already reads as "undo it there, not here"; the alarm stays.
   */
  it("refuses an offline retraction after a dive that names nothing", async () => {
    vi.mocked(log).mockClear();
    const { db, shop, reef, booking, staff } = await manifestContext();
    const now = nowMs();
    const base = {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: booking.booking.id,
      recordedByPersonId: staff.id,
      checkpoint: "after_dive_1" as const,
      source: "offline" as const,
      offlineSnapshotSavedAt: new Date(now - 2 * 60 * 60 * 1000),
    };
    await expect(
      recordRollCall(db, {
        ...base,
        status: "not_boarded",
        clientEventId: "eeeeeeee-5555-4555-8555-eeeeeeeeeeee",
        occurredAt: new Date(now - 70 * 60 * 1000),
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      recordRollCall(db, {
        ...base,
        status: "cleared",
        clientEventId: "ffffffff-6666-4666-8666-ffffffffffff",
        occurredAt: new Date(now - 60 * 60 * 1000),
      }),
    ).resolves.toEqual({ ok: false, reason: "retraction_superseded" });
    expect(log).toHaveBeenCalledWith("manifest.offline_retraction_unnamed", "info", {
      shopId: shop.id,
      tripId: reef.id,
    });
    expect(
      (await getTripManifest(db, shop.id, reef.id, "after_dive_1"))?.divers.find(
        (diver) => diver.bookingId === booking.booking.id,
      )?.rollCall,
    ).toMatchObject({ state: "not_boarded" });
  });

  it("raises the manifest-events push signal for a genuine write but not a duplicate replay", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const issued = await issueWaiverRequest(db, {
      shopId: shop.id,
      bookingId: booking.booking.id,
    });
    if (!issued.ok) throw new Error("expected waiver link");
    await completeWaiver(db, issued.key, {
      signerName: booking.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
    });

    let signalCount = 0;
    const unsubscribe = subscribeManifestEvents(shop.id, reef.id, () => {
      signalCount++;
    });
    try {
      const clientEventId = "33333333-3333-4333-8333-333333333333";
      const first = await recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        source: "offline",
        clientEventId,
        offlineSnapshotSavedAt: nowDate(),
        occurredAt: nowDate(),
      });
      expect(first).toMatchObject({ ok: true });
      expect(signalCount).toBe(1);

      const duplicate = await recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "boarded",
        source: "offline",
        clientEventId,
        offlineSnapshotSavedAt: nowDate(),
        occurredAt: nowDate(),
      });
      expect(duplicate).toMatchObject({ ok: true, duplicate: true });
      expect(signalCount).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("rejects invalid checkpoints and implausible offline clocks", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        checkpoint: "after_dive_3",
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid_checkpoint" });

    await expect(
      recordRollCall(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: booking.booking.id,
        recordedByPersonId: staff.id,
        status: "not_boarded",
        source: "offline",
        clientEventId: "33333333-3333-4333-8333-333333333333",
        // No saved-copy identity is available; raw capture clocks do not prove validity.
        offlineSnapshotSavedAt: undefined,
        occurredAt: new Date(nowMs() - 2 * 60 * 60 * 1000),
      }),
    ).resolves.toEqual({ ok: false, reason: "snapshot_invalid" });
  });

  it("keeps independent same-transaction same-instant opposing evidence conflicted", async () => {
    const { db, shop, reef, booking, staff } = await manifestContext();
    const occurredAt = new Date("2026-07-20T14:00:00.000Z");
    await db.transaction(async (tx) => {
      await seedRollCallEvidence(tx, [
        {
          shopId: shop.id,
          tripId: reef.id,
          bookingId: booking.booking.id,
          recordedByPersonId: staff.id,
          status: "boarded",
          checkpoint: "departure",
          occurredAt,
        },
        {
          shopId: shop.id,
          tripId: reef.id,
          bookingId: booking.booking.id,
          recordedByPersonId: staff.id,
          status: "not_boarded",
          checkpoint: "departure",
          occurredAt,
        },
      ]);
    });
    const written = await db
      .select({
        status: rollCallEventsBothSubjects.status,
        createdAt: rollCallEventsBothSubjects.createdAt,
        seq: rollCallEventsBothSubjects.seq,
      })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, reef.id),
          eq(rollCallEventsBothSubjects.bookingId, booking.booking.id),
          eq(rollCallEventsBothSubjects.checkpoint, "departure"),
        ),
      );
    expect(written).toHaveLength(2);
    // The tie is real: both halves of the old ordering key are equal here.
    const [one, two] = written;
    if (!one || !two) throw new Error("expected both events");
    expect(one.createdAt.getTime()).toBe(two.createdAt.getTime());
    expect(new Set(written.map((row) => row.seq)).size).toBe(2);
    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    const diver = manifest?.divers.find((entry) => entry.bookingId === booking.booking.id);
    expect(diver?.rollCall).toMatchObject({ state: "boarded", evidenceConflict: true });
    expect(diver?.rollCallContext?.evidence).toHaveLength(2);
  });

  it("keeps independent same-transaction crew statements conflicted", async () => {
    const { db, shop, reef, staff } = await manifestContext();
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: reef.id, personId: staff.id })
      .onConflictDoNothing();
    const occurredAt = new Date("2026-07-20T14:00:00.000Z");
    await db.transaction(async (tx) => {
      await seedRollCallEvidence(tx, [
        {
          shopId: shop.id,
          tripId: reef.id,
          ...crewSubject(staff.id),
          recordedByPersonId: staff.id,
          status: "not_boarded",
          checkpoint: "departure",
          occurredAt,
        },
        {
          shopId: shop.id,
          tripId: reef.id,
          ...crewSubject(staff.id),
          recordedByPersonId: staff.id,
          status: "boarded",
          checkpoint: "departure",
          occurredAt,
        },
      ]);
    });
    const written = await db
      .select({ at: rollCallEventsBothSubjects.createdAt, seq: rollCallEventsBothSubjects.seq })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.tripId, reef.id),
          eq(rollCallEventsBothSubjects.crewPersonId, staff.id),
        ),
      );
    expect(new Set(written.map((row) => row.at.getTime())).size).toBe(1);
    expect(new Set(written.map((row) => row.seq)).size).toBe(2);
    const manifest = await getTripManifest(db, shop.id, reef.id, "departure");
    expect(manifest?.crew.find((member) => member.id === staff.id)?.rollCall).toMatchObject({
      state: "boarded",
      evidenceConflict: true,
    });
  });
});
