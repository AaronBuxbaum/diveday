// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { offlineBlobStore } from "./blob-store";
import { appendOfflineRollCall, syncOfflineManifest } from "./queue";
import { loadOfflineManifest, readDiscardedOfflineRecords, saveOfflineManifest } from "./storage";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
afterEach(
  () =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }),
);

const tripId = snapshot().manifests[0].trip.id;

function copyAt(revision: number) {
  return { ...snapshot(), erasureEpochToken: `0.${revision}.${"a".repeat(43)}` };
}

function refreshedCopy() {
  const fresh = { ...copyAt(2), snapshotId: crypto.randomUUID() };
  return {
    shop: fresh.shop,
    payloads: [fresh],
    viewer: { personId: "current-viewer" },
    mayHoldMedicalAlertWords: { [tripId]: false },
  };
}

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

it.each([
  ["no results", {}],
  ["results that are not a list", { results: "applied" }],
  ["null", null],
])("keeps the tap pending when the sync answers with %s", async (_name, answer) => {
  await saveOfflineManifest(snapshot());
  await appendOfflineRollCall(tripId, {
    bookingId: "ready",
    checkpoint: "departure",
    status: "boarded",
  });
  server.use(http.post("/api/offline-manifests/sync", () => HttpResponse.json(answer)));

  await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "sync_unreachable" });
  expect((await loadOfflineManifest(tripId))?.events.map((event) => event.syncStatus)).toEqual([
    "pending",
  ]);
});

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

it("counts nothing pending on a loss notice whose count is not a number", async () => {
  await offlineBlobStore().writeMeta("discarded-pending-roll-call", [
    { tripId, pendingEvents: "two" },
  ]);
  expect(await readDiscardedOfflineRecords()).toMatchObject([{ tripId, pendingEvents: 0 }]);
});

it("asks for review of a tap whose answer carries no id", async () => {
  await saveOfflineManifest(copyAt(1));
  await appendOfflineRollCall(tripId, {
    bookingId: "ready",
    checkpoint: "departure",
    status: "boarded",
  });
  server.use(
    http.post("/api/offline-manifests/sync", () =>
      HttpResponse.json({
        results: [{ status: "applied" }],
        refreshedManifests: refreshedCopy(),
      }),
    ),
  );

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { syncStatus: "pending", reviewRequired: true, rejectionReason: "unanswered_observation" },
  ]);
});

it("treats a note answer it does not know as a note the shop did not keep", async () => {
  await saveOfflineManifest(copyAt(1));
  const queued = await appendOfflineRollCall(tripId, {
    bookingId: "ready",
    checkpoint: "departure",
    status: "not_boarded",
    note: "Last seen at the mooring line.",
  });
  server.use(
    http.post("/api/offline-manifests/sync", () =>
      HttpResponse.json({
        results: [
          {
            clientEventId: queued.events[0].clientEventId,
            status: "applied",
            noteDisposition: "something newer",
          },
        ],
        refreshedManifests: refreshedCopy(),
      }),
    ),
  );

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { syncStatus: "applied", noteDisposition: "discarded_unverified_snapshot" },
  ]);
});
