import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { nowMs } from "@/lib/time/clock";
import { record as asRecord } from "@/test/narrow";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { OfflineStorageBlocked, setOfflineBlobStore } from "./blob-store";
import { appendOfflineRollCall } from "./queue";
import {
  beginOfflineTenantVerificationRound,
  listOfflineManifests,
  loadOfflineManifest,
  OFFLINE_MANIFEST_PENDING_GRACE_MS,
  purgeOfflineManifestsExceptShop,
  saveOfflineManifest,
} from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The store runs on any adapter. This file runs in Node, where there is no
 * IndexedDB at all, so a single direct IndexedDB call left in the store fails it.
 */

const tripId = "11111111-1111-1111-1111-111111111111";

function payload(shopSlug: string, id = tripId): OfflineManifestPayload {
  return {
    shop: {
      slug: shopSlug,
      name: "Blue Mantis Divers",
      timezone: "America/New_York",
      emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
    },
    manifests: [
      {
        trip: {
          ...MANIFEST_TRIP_FACTS,
          id,
          title: "Two-Tank Reef",
          startsAt: "2026-08-01T13:00:00.000Z",
          endsAt: "2026-08-01T16:30:00.000Z",
          plannedDives: 2,
        },
        checkpoint: "departure",
        crew: [],
        divers: [
          {
            ...SOLD_AS_DIVER,
            bookingId: "22222222-2222-2222-2222-222222222222",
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
          overBoatCapacity: 0,
          notHere: 0,
        },
      },
    ],
  };
}

beforeEach(() => setOfflineBlobStore(memoryBlobStore()));
afterEach(() => setOfflineBlobStore(undefined));

describe("the offline manifest store on a non-IndexedDB adapter", () => {
  it("saves, seals, reopens and queues roll call", async () => {
    expect(globalThis.indexedDB).toBeUndefined();
    await saveOfflineManifest(payload("blue-mantis"));
    await appendOfflineRollCall(tripId, {
      bookingId: "22222222-2222-2222-2222-222222222222",
      checkpoint: "departure",
      status: "boarded",
    });
    const reopened = await loadOfflineManifest(tripId);
    expect(reopened?.snapshot.manifests[0].divers[0].fullName).toBe("Nora Quinn");
    expect(reopened?.events.map((event) => event.syncStatus)).toEqual(["pending"]);
    expect(await listOfflineManifests()).toHaveLength(1);
  });

  it("purges another shop's copy only under the newest tenant round", async () => {
    await saveOfflineManifest(payload("reef-runners"));
    const stale = await beginOfflineTenantVerificationRound();
    const current = await beginOfflineTenantVerificationRound();
    expect(await purgeOfflineManifestsExceptShop("blue-mantis", stale)).toEqual([]);
    expect(await purgeOfflineManifestsExceptShop("blue-mantis", current)).toEqual([tripId]);
    expect(await loadOfflineManifest(tripId)).toBeNull();
  });

  it("passes an adapter's OfflineStorageBlocked through instead of treating the copy as corrupt", async () => {
    const store = memoryBlobStore();
    await setAndSave(store);
    const blocked = () => Promise.reject(new OfflineStorageBlocked());
    setOfflineBlobStore({ ...store, readRecord: blocked });
    await expect(saveOfflineManifest(payload("blue-mantis"))).rejects.toBeInstanceOf(
      OfflineStorageBlocked,
    );
    await expect(loadOfflineManifest(tripId)).rejects.toBeInstanceOf(OfflineStorageBlocked);
    setOfflineBlobStore(store);
    expect((await loadOfflineManifest(tripId))?.snapshot.manifests[0].divers).toHaveLength(1);
  });

  it("aborts a refresh blocked once instead of reading the copy a second way", async () => {
    const store = memoryBlobStore();
    await setAndSave(store);
    let blocks = 1;
    setOfflineBlobStore({
      ...store,
      encryptionKey: () =>
        blocks-- > 0 ? Promise.reject(new OfflineStorageBlocked()) : store.encryptionKey(),
    });
    await expect(saveOfflineManifest(payload("blue-mantis"))).rejects.toBeInstanceOf(
      OfflineStorageBlocked,
    );
  });
});

describe("a discard notice the device cannot write", () => {
  afterEach(() => vi.restoreAllMocks());

  class NoticeQuotaError extends Error {
    override name = "NoticeQuotaError";
  }

  // The deletion past the ceiling wins over its own footnote, and the failure
  // leaves a trace naming only the error's class, never its text.
  it.each([
    ["an Error", new NoticeQuotaError("nora@example.com"), "NoticeQuotaError"],
    ["a non-Error throw", "nora@example.com", "unknown_error"],
  ])(
    "still deletes the copy and logs the class when the write rejects with %s",
    async (_name, thrown, errorCode) => {
      const store = memoryBlobStore();
      await setAndSave(store);
      await appendOfflineRollCall(tripId, {
        bookingId: "22222222-2222-2222-2222-222222222222",
        checkpoint: "departure",
        status: "boarded",
      });
      const record = await store.readRecord(tripId);
      if (!record) throw new Error("the saved copy is missing");
      await store.writeRecord({
        ...record,
        expiresAt: new Date(nowMs() - OFFLINE_MANIFEST_PENDING_GRACE_MS - DAY_MS).toISOString(),
      });
      setOfflineBlobStore({
        ...store,
        writeMeta: (name, value) =>
          name === "discarded-pending-roll-call"
            ? Promise.reject(thrown)
            : store.writeMeta(name, value),
      });
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});

      expect(await loadOfflineManifest(tripId)).toBeNull();
      expect(await store.readRecord(tripId)).toBeUndefined();
      const lines = errors.mock.calls.map((call) => String(call[0]));
      const failed = lines
        .map((line) => asRecord(JSON.parse(line)))
        .filter((line) => line.event === "offline_manifest.discard_notice_failed");
      expect(failed).toEqual([expect.objectContaining({ errorCode })]);
      expect(lines.join("\n")).not.toContain("nora@example.com");
    },
  );
});

async function setAndSave(store: ReturnType<typeof memoryBlobStore>) {
  setOfflineBlobStore(store);
  await saveOfflineManifest(payload("blue-mantis"));
}
