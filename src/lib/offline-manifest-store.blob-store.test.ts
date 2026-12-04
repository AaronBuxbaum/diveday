import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { OfflineStorageBlocked, setOfflineBlobStore } from "./offline-blob-store";
import {
  appendOfflineRollCall,
  beginOfflineTenantVerificationRound,
  listOfflineManifests,
  loadOfflineManifest,
  purgeOfflineManifestsExceptShop,
  saveOfflineManifest,
} from "./offline-manifest-store";
import type { OfflineManifestPayload } from "./offline-manifests";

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
});

async function setAndSave(store: ReturnType<typeof memoryBlobStore>) {
  setOfflineBlobStore(store);
  await saveOfflineManifest(payload("blue-mantis"));
}
