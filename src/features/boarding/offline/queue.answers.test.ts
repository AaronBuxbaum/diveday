// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import {
  appendOfflineArrival,
  appendOfflineChecklistCheck,
  appendOfflineRollCall,
  settleOfflineRollCall,
  syncOfflineManifest,
} from "./queue";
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

async function queuedTap() {
  await saveOfflineManifest(copyAt(1));
  const queued = await appendOfflineRollCall(tripId, {
    bookingId: "ready",
    checkpoint: "departure",
    status: "not_boarded",
    note: "Last seen at the mooring line.",
  });
  const [tap] = queued.events;
  if (!tap) throw new Error("the tap was not queued");
  return tap;
}

function answerWith(result: object) {
  server.use(
    http.post("/api/offline-manifests/sync", () =>
      HttpResponse.json({ results: [result], refreshedManifests: refreshedCopy() }),
    ),
  );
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

it("asks for review of a tap whose answer carries no id", async () => {
  await queuedTap();
  answerWith({ status: "applied" });

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { syncStatus: "pending", reviewRequired: true, rejectionReason: "unanswered_observation" },
  ]);
});

it("treats a note answer it does not know as a note the shop did not keep", async () => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status: "applied", noteDisposition: "something newer" });

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { syncStatus: "applied", noteDisposition: "discarded_unverified_snapshot" },
  ]);
});

it("keeps the note and the server's time on a plain yes", async () => {
  const { clientEventId } = await queuedTap();
  const storedOccurredAt = "2026-07-20T14:05:00.000Z";
  answerWith({ clientEventId, status: "applied", storedOccurredAt });

  const [event] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(event).toMatchObject({
    syncStatus: "applied",
    note: "Last seen at the mooring line.",
    storedOccurredAt,
  });
  expect(event).not.toHaveProperty("noteDisposition");
});

it("ignores a server time that is not text", async () => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status: "applied", storedOccurredAt: 5 });

  const [event] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(event?.syncStatus).toBe("applied");
  expect(event).not.toHaveProperty("storedOccurredAt");
});

it("says a note went because its person was erased", async () => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status: "applied", noteDisposition: "discarded_erasure_cutoff" });

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { note: null, noteDisposition: "discarded_erasure_cutoff" },
  ]);
});

it.each(["settled", 5, undefined])("asks for review of a tap answered %s", async (status) => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status });

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { syncStatus: "pending", reviewRequired: true, rejectionReason: "unrecognized_observation" },
  ]);
});

it("keeps the reason a tap was refused", async () => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status: "rejected", reason: "stale_snapshot" });

  expect((await syncOfflineManifest(tripId))?.events).toMatchObject([
    { syncStatus: "rejected", rejectionReason: "stale_snapshot" },
  ]);
});

it.each([
  ["applied", 7],
  ["rejected", undefined],
])("notes the shop's revision only on a tap it took: %s", async (status, syncedAtRevision) => {
  const { clientEventId } = await queuedTap();
  server.use(
    http.post("/api/offline-manifests/sync", () =>
      HttpResponse.json({
        results: [{ clientEventId, status, reason: "stale_snapshot" }],
        snapshotRevisions: { [tripId]: 7 },
        refreshedManifests: refreshedCopy(),
      }),
    ),
  );

  const [event] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(event?.syncStatus).toBe(status);
  expect(event?.syncedAtRevision).toBe(syncedAtRevision);
});

it("keeps a refusal's reason only when it is text", async () => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status: "rejected", reason: { code: 5 } });

  const [event] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(event?.syncStatus).toBe("rejected");
  expect(event?.rejectionReason).toBeUndefined();
});

it.each([
  ["the shop paused syncing", 503, "offline_sync_paused", "sync_paused"],
  ["the server is down for another reason", 503, "recovery_unavailable", "sync_unreachable"],
  ["the device changed shops", 409, "shop_changed", "shop_changed"],
  ["a conflict names no shop change", 409, "offline_sync_paused", "sync_unreachable"],
  ["an outage names a shop change", 503, "shop_changed", "sync_unreachable"],
])("keeps the tap and says why when %s", async (_what, status, error, code) => {
  await queuedTap();
  server.use(
    http.post("/api/offline-manifests/sync", () => HttpResponse.json({ error }, { status })),
  );

  await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code });
  expect((await loadOfflineManifest(tripId))?.events).toMatchObject([{ syncStatus: "pending" }]);
});

/** Answers the send with `results`, after `meanwhile` has happened on this phone. */
function answerAfter(meanwhile: () => Promise<unknown>, results: object[]) {
  server.use(
    http.post("/api/offline-manifests/sync", async () => {
      await meanwhile();
      return HttpResponse.json({ results, refreshedManifests: refreshedCopy() });
    }),
  );
}

it("leaves a mark alone that was settled while the send was out", async () => {
  const { clientEventId } = await queuedTap();
  answerAfter(
    () => settleOfflineRollCall(tripId, clientEventId, { ok: true }),
    [{ clientEventId, status: "rejected", reason: "stale_snapshot" }],
  );

  const [event] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(event?.syncStatus).toBe("applied");
  expect(event).not.toHaveProperty("rejectionReason");
});

it("keeps a tap made while the send was out waiting, with nothing to review", async () => {
  const { clientEventId } = await queuedTap();
  answerAfter(
    () =>
      appendOfflineRollCall(tripId, {
        bookingId: "blocked",
        checkpoint: "departure",
        status: "not_boarded",
      }),
    [{ clientEventId, status: "applied" }],
  );

  const [sent, since] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(sent?.syncStatus).toBe("applied");
  expect(since?.syncStatus).toBe("pending");
  expect(since).not.toHaveProperty("reviewRequired");
});

it("keeps an unanswered check or arrival waiting, with nothing to review", async () => {
  await saveOfflineManifest({
    ...copyAt(1),
    checklist: { items: [{ id: "oxygen", label: "Oxygen kit" }] },
  });
  await appendOfflineChecklistCheck(tripId, {
    checklistItemId: "oxygen",
    status: "checked",
    note: null,
  });
  await appendOfflineArrival(tripId, { bookingId: "ready", status: "arrived" });
  answerAfter(async () => {}, []);

  const synced = await syncOfflineManifest(tripId);
  for (const queued of [synced?.checklistEvents, synced?.arrivalEvents]) {
    expect(queued).toMatchObject([{ syncStatus: "pending" }]);
    expect(queued?.[0]).not.toHaveProperty("reviewRequired");
  }
});

it.each([
  ["rejected", { syncStatus: "pending", reviewRequired: true }],
  ["applied", { syncStatus: "applied" }],
])("holds a tap the shop asks to review only when it refused it: %s", async (status, kept) => {
  const { clientEventId } = await queuedTap();
  answerWith({ clientEventId, status, reason: "review_required" });

  const [event] = (await syncOfflineManifest(tripId))?.events ?? [];
  expect(event).toMatchObject(kept);
  expect(event?.reviewRequired).toBe("reviewRequired" in kept ? true : undefined);
});

it("says it could not reach the shop when the network drops the send", async () => {
  await queuedTap();
  server.use(http.post("/api/offline-manifests/sync", () => HttpResponse.error()));
  await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "sync_unreachable" });
});

it.each([
  ["the answer", { shop: { ...snapshot().shop, slug: "reef-raiders" } }],
  [
    "the copy inside it",
    { payloads: [{ ...copyAt(2), shop: { ...snapshot().shop, slug: "reef-raiders" } }] },
  ],
])("refuses a refreshed copy when %s is another shop's", async (_what, foreign) => {
  const { clientEventId } = await queuedTap();
  server.use(
    http.post("/api/offline-manifests/sync", () =>
      HttpResponse.json({
        results: [{ clientEventId, status: "applied" }],
        refreshedManifests: { ...refreshedCopy(), ...foreign },
      }),
    ),
  );
  await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "shop_changed" });
  expect((await loadOfflineManifest(tripId))?.events).toMatchObject([{ syncStatus: "pending" }]);
});
