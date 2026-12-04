// @vitest-environment jsdom
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nowDate } from "@/lib/time/clock";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { type OfflineBlobStore, setOfflineBlobStore } from "./offline-blob-store";
import {
  acknowledgeDiscardedOfflineRecords,
  appendOfflineRollCall,
  beginOfflineTenantVerificationRound,
  completeOfflineRollCallConfirmation,
  type DiscardedOfflineRecord,
  discardOfflineRollCallReview,
  loadOfflineManifest,
  OFFLINE_MANIFEST_PENDING_GRACE_MS,
  type OfflineManifestChangeReason,
  prepareOfflineRollCallConfirmation,
  purgeOfflineManifestsExceptShop,
  readDiscardedOfflineRecords,
  releaseOfflineRollCallConfirmation,
  saveOfflineManifest,
  saveOfflineMedicalAlerts,
  subscribeOfflineManifestChanges,
  syncOfflineManifest,
} from "./offline-manifest-store";
import { OFFLINE_MANIFEST_RECORD_VERSION, type OfflineManifestPayload } from "./offline-manifests";

/**
 * **A write under a stale tenant round never lands, and says so.** Every
 * store write that carries a round is refused as `shop_changed` once a newer
 * round has begun, and lands while its round is the newest. The purge's last
 * check reads only the record's plaintext metadata, so these tests change that
 * metadata on the stored record to reach it. Run on the memory adapter, which
 * lets a test read and change exactly what the store wrote.
 */

const tripId = "11111111-1111-1111-1111-111111111111";
const bookingId = "22222222-2222-2222-2222-222222222222";
const savedBy = { personId: "p-1", name: "Sal Moretti", savedAt: "2026-07-21T13:00:00.000Z" };

function payload(shopSlug = "blue-mantis", token?: string): OfflineManifestPayload {
  return {
    shop: {
      slug: shopSlug,
      name: "Blue Mantis Divers",
      timezone: "America/New_York",
      emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
    },
    ...(token ? { erasureEpochToken: token } : {}),
    manifests: [
      {
        trip: {
          id: tripId,
          title: "Two-Tank Reef",
          startsAt: "2026-08-01T13:00:00.000Z",
          endsAt: "2026-08-01T16:30:00.000Z",
          plannedDives: 2,
        },
        checkpoint: "departure",
        crew: [],
        divers: [
          {
            bookingId,
            fullName: "Nora Quinn",
            email: null,
            emergencyContactName: "Sam Quinn",
            emergencyContactPhone: "+1-305-555-0100",
            readiness: { status: "ready", blockers: [] },
            rentalFit: { state: "not_recorded" as const },
            nitroxRequested: false,
            rollCall: undefined,
          },
        ],
        summary: {
          totalDivers: 1,
          ready: 1,
          blocked: 0,
          boarded: 0,
          notBoarded: 0,
          notBackAboard: 0,
          awaiting: 1,
          unaccountedFor: 1,
          overCapacity: 0,
          notHere: 0,
        },
      },
    ],
  };
}

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());

let store: OfflineBlobStore;
let changes: OfflineManifestChangeReason[];
let unsubscribe: () => void;

beforeEach(() => {
  store = memoryBlobStore();
  setOfflineBlobStore(store);
  changes = [];
  unsubscribe = subscribeOfflineManifestChanges((_tripId, source) => {
    if (source.origin === "same-document") changes.push(source.reason);
  });
});
afterEach(() => {
  unsubscribe();
  server.resetHandlers();
  setOfflineBlobStore(undefined);
  vi.unstubAllGlobals();
});

/** Two rounds: the first is stale the moment the second begins. */
async function staleAndCurrent() {
  const stale = await beginOfflineTenantVerificationRound();
  const current = await beginOfflineTenantVerificationRound();
  return { stale, current };
}

async function changeStoredRecord(change: (record: Record<string, unknown>) => void) {
  const record = await store.readRecord(tripId);
  if (!record) throw new Error("no stored record");
  const changed = { ...record } as Record<string, unknown>;
  change(changed);
  await store.writeRecord(changed as unknown as typeof record);
}

/** Seals a decrypted shape the store did not write, with the store's own key and binding. */
async function sealForeignShape(value: unknown, expiresAt = "2999-01-01T00:00:00.000Z") {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(`${OFFLINE_MANIFEST_RECORD_VERSION}:${tripId}`),
    },
    await store.encryptionKey(),
    new TextEncoder().encode(JSON.stringify(value)),
  );
  await store.writeRecord({ tripId, expiresAt, iv: iv.buffer, ciphertext });
}

/** A queued observation the server left unanswered, so it waits for review. */
async function observationAwaitingReview() {
  await saveOfflineManifest(payload());
  const queued = await appendOfflineRollCall(tripId, {
    bookingId,
    checkpoint: "departure",
    status: "not_boarded",
  });
  server.use(
    http.post("*/api/offline-manifests/sync", () =>
      HttpResponse.json(withRefreshedSyncFrame(payload(), { results: [] }, { events: [] })),
    ),
  );
  await syncOfflineManifest(tripId);
  return queued.events[0].clientEventId;
}

describe("the tenant round", () => {
  it("refuses to allocate past the largest safe round", async () => {
    await store.writeMeta("tenant-verification-round", Number.MAX_SAFE_INTEGER);
    await expect(beginOfflineTenantVerificationRound()).rejects.toThrow("not allocated");
  });
});

describe("the discard notices", () => {
  const notice = (noticeId: string): DiscardedOfflineRecord => ({
    noticeId,
    tripId,
    tripTitle: "Two-Tank Reef",
    shopName: "Blue Mantis Divers",
    shopSlug: "blue-mantis",
    pendingEvents: 1,
    discardedAt: "2026-07-21T13:00:00.000Z",
  });

  it("keeps the notices nobody acknowledged and removes the list once all are", async () => {
    await store.writeMeta("discarded-pending-roll-call", [notice("n-1"), notice("n-2")]);
    await acknowledgeDiscardedOfflineRecords([{ noticeId: "n-1" }]);
    expect(await store.readMeta("discarded-pending-roll-call")).toEqual([notice("n-2")]);
    await acknowledgeDiscardedOfflineRecords([{ noticeId: "n-2" }]);
    expect(await store.readMeta("discarded-pending-roll-call")).toBeUndefined();
  });
});

describe("a stored copy that cannot be read", () => {
  for (const shape of [null, 5, { snapshot: {} }]) {
    it(`refuses a sealed ${JSON.stringify(shape)} as an unrecognized shape`, async () => {
      await sealForeignShape(shape);
      await expect(loadOfflineManifest(tripId)).rejects.toThrow("unrecognized shape");
    });
  }

  it("deletes unreadable bytes past their expiry, and says so", async () => {
    await store.writeRecord({
      tripId,
      expiresAt: "2000-01-01T00:00:00.000Z",
      iv: new ArrayBuffer(12),
      ciphertext: new ArrayBuffer(32),
    });
    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
    expect(await store.readRecord(tripId)).toBeUndefined();
    expect(changes).toEqual(["delete"]);
  });

  it("keeps unreadable bytes still inside their expiry", async () => {
    await store.writeRecord({
      tripId,
      expiresAt: "2999-01-01T00:00:00.000Z",
      iv: new ArrayBuffer(12),
      ciphertext: new ArrayBuffer(32),
    });
    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
    expect(await store.readRecord(tripId)).toBeDefined();
    expect(changes).toEqual([]);
  });
});

describe("a copy expired with a roll call still queued", () => {
  it("goes at the very moment the pending grace ends, and the loss is noted", async () => {
    await saveOfflineManifest(payload());
    await appendOfflineRollCall(tripId, { bookingId, checkpoint: "departure", status: "boarded" });
    const graceEnds = nowDate().getTime() - OFFLINE_MANIFEST_PENDING_GRACE_MS;
    await changeStoredRecord((record) => (record.expiresAt = new Date(graceEnds).toISOString()));
    expect(await loadOfflineManifest(tripId)).toBeNull();
    expect(await store.readRecord(tripId)).toBeUndefined();
    expect(await readDiscardedOfflineRecords()).toMatchObject([{ tripId, pendingEvents: 1 }]);
  });
});

describe("the purge's last check, on the stored metadata alone", () => {
  async function foreignCopy(shopSlug = "reef-runners") {
    await saveOfflineManifest(payload(shopSlug));
    changes = [];
    return (await staleAndCurrent()).current;
  }

  it("deletes another shop's copy, a one-letter slug included, and says so", async () => {
    const round = await foreignCopy("r");
    expect(await purgeOfflineManifestsExceptShop("blue-mantis", round)).toEqual([tripId]);
    expect(await store.readRecord(tripId)).toBeUndefined();
    expect(changes).toEqual(["delete"]);
  });

  for (const [label, change] of [
    ["no shop", (record: Record<string, unknown>) => delete record.shopSlug],
    ["an empty shop", (record: Record<string, unknown>) => (record.shopSlug = "")],
    ["the current shop", (record: Record<string, unknown>) => (record.shopSlug = "blue-mantis")],
    ["queued events", (record: Record<string, unknown>) => (record.pendingEvents = 2)],
    ["no event count", (record: Record<string, unknown>) => delete record.pendingEvents],
  ] as const) {
    it(`keeps a copy whose stored metadata names ${label}, and announces nothing`, async () => {
      const round = await foreignCopy();
      await changeStoredRecord(change);
      expect(await purgeOfflineManifestsExceptShop("blue-mantis", round)).toEqual([]);
      expect(await store.readRecord(tripId)).toBeDefined();
      expect(changes).toEqual([]);
    });
  }
});

describe("saving", () => {
  it("asks the device to keep its saved copies after a save", async () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { ...navigator, storage: { persist } });
    await saveOfflineManifest(payload());
    await vi.waitFor(async () =>
      expect(await store.readMeta("storage-persistence")).toBe("granted"),
    );
    expect(persist).toHaveBeenCalledOnce();
  });

  it("refuses an older render's revocation under a stale round, and lands it under the newest", async () => {
    await saveOfflineManifest(payload("blue-mantis", `4.2.${"A".repeat(43)}`));
    const { stale, current } = await staleAndCurrent();
    const older = payload("blue-mantis", `4.1.${"A".repeat(43)}`);
    await expect(
      saveOfflineManifest(older, { keepMedicalAlertWords: false, tenantRound: stale }),
    ).rejects.toMatchObject({ code: "shop_changed" });
    await expect(
      saveOfflineManifest(older, { keepMedicalAlertWords: false, tenantRound: current }),
    ).resolves.toMatchObject({ snapshot: { erasureEpochToken: `4.2.${"A".repeat(43)}` } });
  });

  it("refuses saved medical-alert words under a stale round, and keeps them under the newest", async () => {
    await saveOfflineManifest(payload());
    const { stale, current } = await staleAndCurrent();
    await expect(saveOfflineMedicalAlerts(tripId, {}, savedBy, stale)).rejects.toMatchObject({
      code: "shop_changed",
    });
    await expect(saveOfflineMedicalAlerts(tripId, {}, savedBy, current)).resolves.toBeTruthy();
  });
});

describe("a sync whose shop changed while it was in flight", () => {
  it("refuses to clear the discarded notes", async () => {
    await saveOfflineManifest(payload());
    const queued = await appendOfflineRollCall(tripId, {
      bookingId,
      checkpoint: "departure",
      status: "not_boarded",
      note: "Back on the ladder",
    });
    const id = queued.events[0].clientEventId;
    server.use(
      http.post("*/api/offline-manifests/sync", async () => {
        await beginOfflineTenantVerificationRound();
        return HttpResponse.json({
          results: [
            { clientEventId: id, status: "applied", noteDisposition: "discarded_erasure_cutoff" },
          ],
        });
      }),
    );
    await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "shop_changed" });
    expect((await loadOfflineManifest(tripId))?.events[0]).toMatchObject({
      clientEventId: id,
      syncStatus: "pending",
    });
  });

  it("refuses to settle the queue after the refreshed copy was saved", async () => {
    await saveOfflineManifest(payload());
    const queued = await appendOfflineRollCall(tripId, {
      bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    const id = queued.events[0].clientEventId;
    let armed = false;
    const writeRecord = store.writeRecord;
    setOfflineBlobStore({
      ...store,
      writeRecord: async (record, options) => {
        const written = await writeRecord(record, options);
        if (armed) {
          armed = false;
          await beginOfflineTenantVerificationRound();
        }
        return written;
      },
    });
    server.use(
      http.post("*/api/offline-manifests/sync", () => {
        armed = true;
        return HttpResponse.json(
          withRefreshedSyncFrame(
            payload(),
            { results: [{ clientEventId: id, status: "applied" }] },
            { events: queued.events },
          ),
        );
      }),
    );
    await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "shop_changed" });
    expect((await loadOfflineManifest(tripId))?.events[0]).toMatchObject({
      clientEventId: id,
      syncStatus: "pending",
    });
  });
});

describe("a review under a stale round", () => {
  const context = { snapshotId: "review-snapshot", meetingDay: 0, witness: "proof" };
  const prepare = (id: string, round: number) =>
    prepareOfflineRollCallConfirmation(tripId, id, "boarded", "blue-mantis", round, context);
  const stored = async () => (await loadOfflineManifest(tripId))?.events[0];

  it("reserves no confirmation, and reserves one under the newest round", async () => {
    const id = await observationAwaitingReview();
    const { stale, current } = await staleAndCurrent();
    await expect(prepare(id, stale)).rejects.toMatchObject({ code: "shop_changed" });
    expect((await stored())?.reviewConfirmation).toBeUndefined();
    const prepared = await prepare(id, current);
    expect((await stored())?.reviewConfirmation?.clientEventId).toBe(prepared.confirmationId);
  });

  it("records no confirmed receipt, and records it under the newest round", async () => {
    const id = await observationAwaitingReview();
    const { stale, current } = await staleAndCurrent();
    const { confirmationId } = await prepare(id, current);
    await expect(
      completeOfflineRollCallConfirmation(tripId, id, confirmationId, "blue-mantis", stale),
    ).rejects.toMatchObject({ code: "shop_changed" });
    expect((await stored())?.reviewResolution).toBeUndefined();
    await completeOfflineRollCallConfirmation(tripId, id, confirmationId, "blue-mantis", current);
    expect((await stored())?.reviewResolution).toBe("confirmed");
  });

  it("releases no confirmation, and releases it under the newest round", async () => {
    const id = await observationAwaitingReview();
    const { stale, current } = await staleAndCurrent();
    const { confirmationId } = await prepare(id, current);
    await expect(
      releaseOfflineRollCallConfirmation(tripId, id, confirmationId, "blue-mantis", stale),
    ).rejects.toMatchObject({ code: "shop_changed" });
    expect((await stored())?.reviewConfirmation?.clientEventId).toBe(confirmationId);
    await releaseOfflineRollCallConfirmation(tripId, id, confirmationId, "blue-mantis", current);
    expect((await stored())?.reviewConfirmation).toBeUndefined();
  });

  it("discards nothing, and discards the review under the newest round", async () => {
    const id = await observationAwaitingReview();
    const { stale, current } = await staleAndCurrent();
    await expect(
      discardOfflineRollCallReview(tripId, id, "blue-mantis", stale),
    ).rejects.toMatchObject({ code: "shop_changed" });
    expect((await stored())?.clientEventId).toBe(id);
    await discardOfflineRollCallReview(tripId, id, "blue-mantis", current);
    expect(await stored()).toBeUndefined();
  });
});
