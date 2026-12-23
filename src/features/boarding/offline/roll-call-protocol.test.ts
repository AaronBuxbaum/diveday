import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { offlineSyncRequest } from "@/test/offline-sync-request";
// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { OFFLINE_MANIFEST_RECORD_VERSION } from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADER } from "@/lib/boarding/roll-call-protocol";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { appendOfflineRollCall, syncOfflineManifest } from "./queue";
import { loadOfflineManifest, saveOfflineManifest } from "./storage";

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

it("retains opaque legacy queues unchanged after a protocol refusal and retries them with capability", async () => {
  const copy = snapshot();
  await saveOfflineManifest({ shop: copy.shop, manifests: copy.manifests });
  const queued = await appendOfflineRollCall("trip-1", {
    bookingId: "ready",
    checkpoint: "after_dive_1",
    status: "not_boarded",
  });
  const original = queued.events[0];
  expect(original.observedEvidenceIds).toBeUndefined();
  server.use(
    http.post("*/api/offline-manifests/sync", () =>
      HttpResponse.json({ error: "offline_update_required" }, { status: 426 }),
    ),
  );
  await expect(syncOfflineManifest("trip-1")).rejects.toThrow();
  const held = await loadOfflineManifest("trip-1");
  expect(held?.snapshot.version).toBe(OFFLINE_MANIFEST_RECORD_VERSION);
  expect(held?.events[0]).toEqual(original);
  expect(held?.events[0].syncStatus).toBe("pending");
  server.use(
    http.post("*/api/offline-manifests/sync", async ({ request }) => {
      expect(request.headers.get(ROLL_CALL_PROTOCOL_HEADER)).toBe("3");
      const body = offlineSyncRequest(await request.json());
      expect(body.events[0]).toEqual(original);
      return HttpResponse.json(
        withRefreshedSyncFrame(
          copy,
          {
            results: [{ clientEventId: original.clientEventId, status: "applied" }],
          },
          { events: body.events },
        ),
      );
    }),
  );
  await syncOfflineManifest("trip-1");
  expect((await loadOfflineManifest("trip-1"))?.events[0]).toMatchObject({
    clientEventId: original.clientEventId,
    syncStatus: "applied",
  });
});
