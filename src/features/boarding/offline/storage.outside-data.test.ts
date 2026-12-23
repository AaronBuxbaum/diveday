// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, expect, it } from "vitest";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { offlineBlobStore } from "./blob-store";
import { loadOfflineManifest, readDiscardedOfflineRecords, saveOfflineManifest } from "./storage";

afterEach(
  () =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }),
);

const tripId = snapshot().manifests[0].trip.id;

function putRawRecord(row: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("diveday-offline-manifests");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const write = db.transaction("manifests", "readwrite").objectStore("manifests").put(row);
      write.onerror = () => reject(write.error);
      write.onsuccess = () => {
        db.close();
        resolve();
      };
    };
  });
}

it("still says a stored row it cannot open is there, and lets a save replace it", async () => {
  await saveOfflineManifest(snapshot());
  await putRawRecord({ tripId, version: "5", iv: "not bytes" });

  expect(await offlineBlobStore().readRecord(tripId)).toMatchObject({ tripId });
  await expect(loadOfflineManifest(tripId)).rejects.toThrow();
  await saveOfflineManifest(snapshot());
  expect((await loadOfflineManifest(tripId))?.snapshot.shop.slug).toBe(snapshot().shop.slug);
});

it("never offers a row with no shop or count for the cross-shop purge", async () => {
  await saveOfflineManifest(snapshot());
  await putRawRecord({ tripId });
  const seen: unknown[] = [];
  await offlineBlobStore().deleteRecord(tripId, {
    when: (record) => {
      seen.push(record?.shopSlug, record?.pendingEvents === 0);
      return false;
    },
  });
  expect(seen).toEqual([undefined, false]);
});

it("still shows a loss notice that lacks a field, and drops what is not a notice", async () => {
  await offlineBlobStore().writeMeta("discarded-pending-roll-call", [
    { tripId, tripTitle: "Two-Tank Reef", pendingEvents: 2 },
    "not a notice",
  ]);
  expect(await readDiscardedOfflineRecords()).toEqual([
    {
      noticeId: "",
      tripId,
      tripTitle: "Two-Tank Reef",
      shopName: "",
      shopSlug: "",
      pendingEvents: 2,
      discardedAt: "",
    },
  ]);
});

it("names nothing and counts nothing pending where a loss notice holds the wrong kind of value", async () => {
  await offlineBlobStore().writeMeta("discarded-pending-roll-call", [
    { tripId, tripTitle: 5, pendingEvents: "two" },
  ]);
  expect(await readDiscardedOfflineRecords()).toMatchObject([
    { tripId, tripTitle: "", pendingEvents: 0 },
  ]);
});
