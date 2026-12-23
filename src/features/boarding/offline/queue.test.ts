// @vitest-environment jsdom
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type {
  OfflineArrivalEvent,
  OfflineManifestPayload,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { setOfflineBlobStore } from "./blob-store";
import {
  appendOfflineArrival,
  appendOfflineRollCall,
  settleOfflineRollCall,
  syncOfflineManifest,
} from "./queue";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  saveOfflineManifest,
} from "./storage";

const tripId = "11111111-1111-1111-1111-111111111111";
const bookingId = "22222222-2222-2222-2222-222222222222";
const payload: OfflineManifestPayload = {
  shop: {
    slug: "blue-mantis",
    name: "Blue Mantis Divers",
    timezone: "America/New_York",
    emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
  },
  manifests: [
    {
      trip: {
        ...MANIFEST_TRIP_FACTS,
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
          ...SOLD_AS_DIVER,
          bookingId,
          fullName: "Nora Quinn",
          email: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "not_recorded" },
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

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
afterEach(
  () =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("failed to reset IndexedDB"));
    }),
);

it("sends a check-in the counter has not heard yet, and never one it already has", async () => {
  await saveOfflineManifest(payload);
  const arrived = (await appendOfflineArrival(tripId, { bookingId, status: "arrived" }))
    .arrivalEvents?.[0];
  if (!arrived) throw new Error("the check-in was not queued");
  const sent: string[][] = [];
  server.use(
    http.post("/api/offline-manifests/sync", async ({ request }) => {
      const body = (await request.json()) as { arrivalEvents: OfflineArrivalEvent[] };
      const ids = body.arrivalEvents.map((event) => event.clientEventId);
      sent.push(ids);
      return HttpResponse.json(
        withRefreshedSyncFrame(
          payload,
          {
            results: ids.map((clientEventId) => ({ clientEventId, status: "applied" })),
            snapshotRevisions: { [tripId]: sent.length + 1 },
          },
          { arrivalEvents: body.arrivalEvents },
        ),
      );
    }),
  );

  const synced = await syncOfflineManifest(tripId);
  expect(synced?.arrivalEvents?.map((event) => event.syncStatus)).toEqual(["applied"]);
  await syncOfflineManifest(tripId, undefined, undefined, { refreshWhenQuiet: true });

  expect(sent).toEqual([[arrived.clientEventId], []]);
});

it("says a newer round took the write when one began as the sync settled, and keeps the tap", async () => {
  const store = memoryBlobStore();
  let writesUntilNewerRound = Number.POSITIVE_INFINITY;
  setOfflineBlobStore({
    ...store,
    writeRecord: async (record, options) => {
      const written = await store.writeRecord(record, options);
      writesUntilNewerRound -= 1;
      if (writesUntilNewerRound === 0) await beginOfflineTenantVerificationRound();
      return written;
    },
  });
  onTestFinished(() => setOfflineBlobStore(undefined));
  await saveOfflineManifest(payload);
  await appendOfflineRollCall(tripId, { bookingId, checkpoint: "departure", status: "boarded" });
  server.use(
    http.post("/api/offline-manifests/sync", async ({ request }) => {
      const { events } = (await request.json()) as { events: OfflineRollCallEvent[] };
      writesUntilNewerRound = 1;
      return HttpResponse.json(
        withRefreshedSyncFrame(
          payload,
          { results: events.map(({ clientEventId }) => ({ clientEventId, status: "applied" })) },
          { events },
        ),
      );
    }),
  );
  await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "round_superseded" });
  expect((await loadOfflineManifest(tripId))?.events[0]?.syncStatus).toBe("pending");
});

describe("settling one tap with the answer DiveDay gave it", () => {
  const OCCURRED = "2026-08-01T12:31:00.000Z";
  const events = async () => (await loadOfflineManifest(tripId))?.events;

  async function twoTaps() {
    await saveOfflineManifest(payload);
    for (const clientEventId of ["tap-1", "tap-2"])
      await appendOfflineRollCall(tripId, {
        bookingId,
        checkpoint: "departure",
        status: "boarded",
        clientEventId,
      });
  }

  it("marks only that tap sent, with the time and revision DiveDay gave", async () => {
    await twoTaps();
    await settleOfflineRollCall(tripId, "tap-1", {
      ok: true,
      storedOccurredAt: OCCURRED,
      snapshotRevision: 7,
    });
    const [first, second] = (await events()) ?? [];
    expect(first).toMatchObject({
      clientEventId: "tap-1",
      syncStatus: "applied",
      storedOccurredAt: OCCURRED,
      syncedAtRevision: 7,
    });
    expect(second).toMatchObject({ clientEventId: "tap-2", syncStatus: "pending" });
    expect(second).not.toHaveProperty("storedOccurredAt");
  });

  it("withdraws only the refused tap", async () => {
    await twoTaps();
    await settleOfflineRollCall(tripId, "tap-1", { ok: false });
    expect(await events()).toMatchObject([{ clientEventId: "tap-2", syncStatus: "pending" }]);
  });

  it("never takes back a tap DiveDay already has", async () => {
    await twoTaps();
    await settleOfflineRollCall(tripId, "tap-1", { ok: true, storedOccurredAt: OCCURRED });
    await settleOfflineRollCall(tripId, "tap-1", { ok: false });
    expect((await events())?.[0]).toMatchObject({
      clientEventId: "tap-1",
      syncStatus: "applied",
      storedOccurredAt: OCCURRED,
    });
  });

  it("changes nothing for a tap this phone does not hold, or with no copy", async () => {
    await expect(settleOfflineRollCall(tripId, "tap-1", { ok: false })).resolves.toBeUndefined();
    expect(await loadOfflineManifest(tripId)).toBeNull();
    await twoTaps();
    await settleOfflineRollCall(tripId, "tap-9", { ok: false });
    expect(await events()).toHaveLength(2);
  });
});
