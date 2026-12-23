// @vitest-environment jsdom
import { anOfflineChecklistEvent } from "@/test/offline-manifest";
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import {
  OFFLINE_MANIFEST_RECORD_VERSION,
  type OfflineArrivalEvent,
} from "@/lib/boarding/offline-manifests";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { offlineBlobStore } from "./blob-store";
import { appendOfflineRollCall } from "./queue";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  readDiscardedOfflineRecords,
  saveOfflineManifest,
} from "./storage";

const PREVIOUS_VERSION = OFFLINE_MANIFEST_RECORD_VERSION - 1;
const tripId = "trip-1";
const SAVED_AT = "2026-07-20T14:00:00.000Z";
const EXPIRES_AT = "2099-07-27T14:00:00.000Z";

afterEach(
  () =>
    new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    }),
);

function freshPayload() {
  const { shop, manifests } = snapshot();
  return { shop, manifests };
}

async function storedRecord() {
  const stored = await offlineBlobStore().readRecord(tripId);
  if (!stored) throw new Error("no record is stored");
  return stored;
}

async function resealUnder(version: number, envelope: object | null) {
  const store = offlineBlobStore();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`${version}:${tripId}`) },
    await store.encryptionKey(),
    new TextEncoder().encode(JSON.stringify(envelope)),
  );
  await store.writeRecord({ ...(await storedRecord()), version, iv: iv.buffer, ciphertext });
}

async function makeUnreadable(version: number) {
  await offlineBlobStore().writeRecord({
    ...(await storedRecord()),
    version,
    ciphertext: new Uint8Array([1, 2, 3, 4]).buffer,
  });
}

async function expire() {
  await offlineBlobStore().writeRecord({
    ...(await storedRecord()),
    expiresAt: "2000-01-01T00:00:00.000Z",
  });
}

async function savedWithPendingRollCall() {
  await saveOfflineManifest(freshPayload());
  return appendOfflineRollCall(tripId, {
    bookingId: "ready",
    checkpoint: "departure",
    status: "boarded",
  });
}

describe("loadOfflineManifest", () => {
  it("seals each copy with the twelve-byte nonce AES-GCM is built for", async () => {
    await saveOfflineManifest(freshPayload());
    expect((await storedRecord()).iv.byteLength).toBe(12);
  });

  it.each(["checklistEvents", "arrivalEvents"] as const)(
    "opens a copy saved without %s and carries its unsent roll call through a refresh",
    async (missing) => {
      const { [missing]: _missing, ...older } = await savedWithPendingRollCall();
      await resealUnder(OFFLINE_MANIFEST_RECORD_VERSION, older);

      expect(await loadOfflineManifest(tripId)).toMatchObject({
        [missing]: [],
        events: [{ syncStatus: "pending" }],
      });
      await saveOfflineManifest(freshPayload());
      expect((await loadOfflineManifest(tripId))?.events).toMatchObject([
        { syncStatus: "pending" },
      ]);
      expect(await readDiscardedOfflineRecords()).toEqual([]);
    },
  );

  it.each([
    ["no list of roll calls", { events: undefined }],
    ["no list of checklist ticks", { checklistEvents: null }],
    ["no shop or people", { snapshot: { savedAt: SAVED_AT, expiresAt: EXPIRES_AT } }],
    ["no time it was saved", { snapshot: { ...freshPayload(), expiresAt: EXPIRES_AT } }],
    ["no time it expires", { snapshot: { ...freshPayload(), savedAt: SAVED_AT } }],
  ])("refuses a copy with %s", async (_missing, broken) => {
    const whole = await savedWithPendingRollCall();
    await resealUnder(OFFLINE_MANIFEST_RECORD_VERSION, { ...whole, ...broken });

    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
  });

  it("refuses a copy sealed under the previous record version and keeps it stored", async () => {
    const envelope = await savedWithPendingRollCall();
    await resealUnder(PREVIOUS_VERSION, envelope);

    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
    expect((await storedRecord()).version).toBe(PREVIOUS_VERSION);
  });

  it("names the unsynced roll call it deletes with an expired copy of another version", async () => {
    const envelope = await savedWithPendingRollCall();
    await resealUnder(PREVIOUS_VERSION, envelope);
    await expire();

    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
    expect(await offlineBlobStore().readRecord(tripId)).toBeUndefined();
    expect(await readDiscardedOfflineRecords()).toMatchObject([
      { tripId, tripTitle: "Two-Tank Reef", shopName: "Blue Mantis", pendingEvents: 1 },
    ]);
  });

  it("deletes an expired copy of another version with nothing pending and no notice", async () => {
    const envelope = await saveOfflineManifest(freshPayload());
    await resealUnder(PREVIOUS_VERSION, envelope);
    await expire();

    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
    expect(await offlineBlobStore().readRecord(tripId)).toBeUndefined();
    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });

  it("deletes an expired copy of another version it cannot open, with no notice to name", async () => {
    await savedWithPendingRollCall();
    await makeUnreadable(PREVIOUS_VERSION);
    await expire();

    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
    expect(await offlineBlobStore().readRecord(tripId)).toBeUndefined();
    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });
});

describe("saveOfflineManifest over a copy it can read", () => {
  it("keeps the chosen meeting day and the unsynced marks, and writes no notice", async () => {
    const envelope = await savedWithPendingRollCall();
    await resealUnder(OFFLINE_MANIFEST_RECORD_VERSION, {
      ...envelope,
      selectedRollCallMeetingDay: 2,
    });

    const refreshed = await saveOfflineManifest(freshPayload());

    expect(refreshed.selectedRollCallMeetingDay).toBe(2);
    expect(refreshed.events).toEqual(envelope.events);
    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });
});

describe("saveOfflineManifest over a copy of another record version", () => {
  it("carries every unsynced queue onto the refreshed copy", async () => {
    const envelope = await savedWithPendingRollCall();
    const checklistEvents = [anOfflineChecklistEvent({ clientEventId: "checklist-1", tripId })];
    const arrivalEvents: OfflineArrivalEvent[] = [
      {
        clientEventId: "arrival-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-07-20T11:00:00.000Z",
        tripId,
        bookingId: "ready",
        status: "arrived",
        occurredAt: "2026-07-20T11:30:00.000Z",
        syncStatus: "pending",
      },
    ];
    await resealUnder(PREVIOUS_VERSION, { ...envelope, checklistEvents, arrivalEvents });

    const refreshed = await saveOfflineManifest(freshPayload());

    expect(refreshed.events).toEqual(envelope.events);
    expect(refreshed.checklistEvents).toEqual(checklistEvents);
    expect(refreshed.arrivalEvents).toEqual(arrivalEvents);
    expect((await loadOfflineManifest(tripId))?.events).toEqual(envelope.events);
    expect((await storedRecord()).version).toBe(OFFLINE_MANIFEST_RECORD_VERSION);
    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });

  it("clears carried notes when the older copy never proved its erasure epoch", async () => {
    await saveOfflineManifest(freshPayload());
    const envelope = await appendOfflineRollCall(tripId, {
      bookingId: "ready",
      checkpoint: "departure",
      status: "not_boarded",
      note: "Last seen at the mooring line.",
    });
    await resealUnder(PREVIOUS_VERSION, envelope);

    const refreshed = await saveOfflineManifest({
      ...freshPayload(),
      erasureEpochToken: `3.1.${"A".repeat(43)}`,
    });

    expect(refreshed.events).toMatchObject([
      { note: null, noteDisposition: "discarded_unverified_snapshot", syncStatus: "pending" },
    ]);
  });
});

describe("saveOfflineManifest over a copy it cannot read", () => {
  it.each([
    ["sealed under this version", OFFLINE_MANIFEST_RECORD_VERSION],
    ["sealed under another version", PREVIOUS_VERSION],
  ])("writes a discard notice for the unsynced roll call on a copy %s", async (_name, version) => {
    await savedWithPendingRollCall();
    await makeUnreadable(version);

    const refreshed = await saveOfflineManifest(freshPayload());

    expect(refreshed.events).toEqual([]);
    expect((await loadOfflineManifest(tripId))?.snapshot.snapshotId).toBe(
      refreshed.snapshot.snapshotId,
    );
    expect(await readDiscardedOfflineRecords()).toMatchObject([
      {
        tripId,
        tripTitle: "Two-Tank Reef",
        shopName: "Blue Mantis",
        shopSlug: "blue-mantis",
        pendingEvents: 1,
      },
    ]);
  });

  it.each([
    ["no manifest, under this version", OFFLINE_MANIFEST_RECORD_VERSION, {}],
    ["no manifest, under another version", PREVIOUS_VERSION, {}],
    ["nothing, under this version", OFFLINE_MANIFEST_RECORD_VERSION, null],
    ["nothing, under another version", PREVIOUS_VERSION, null],
  ])(
    "refuses a copy holding %s, and names its roll call when replaced",
    async (_name, version, held) => {
      await savedWithPendingRollCall();
      await resealUnder(version, held);

      await expect(loadOfflineManifest(tripId)).rejects.toThrow();
      expect((await saveOfflineManifest(freshPayload())).events).toEqual([]);
      expect(await readDiscardedOfflineRecords()).toMatchObject([{ tripId, pendingEvents: 1 }]);
    },
  );

  it("writes no notice when the refresh is refused and the unreadable copy stays", async () => {
    await savedWithPendingRollCall();
    await makeUnreadable(OFFLINE_MANIFEST_RECORD_VERSION);
    const staleRound = await beginOfflineTenantVerificationRound();
    await beginOfflineTenantVerificationRound();

    await expect(
      saveOfflineManifest(freshPayload(), { tenantRound: staleRound }),
    ).rejects.toMatchObject({ code: "round_superseded" });
    await expect(
      saveOfflineManifest(freshPayload(), { tenantRound: staleRound }),
    ).rejects.toMatchObject({ code: "round_superseded" });

    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });

  it("replaces a copy with nothing pending without a notice", async () => {
    await saveOfflineManifest(freshPayload());
    await makeUnreadable(OFFLINE_MANIFEST_RECORD_VERSION);

    await saveOfflineManifest(freshPayload());

    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });
});
