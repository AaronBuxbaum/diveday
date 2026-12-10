// @vitest-environment jsdom
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import "fake-indexeddb/auto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { OfflineArrivalEvent, OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { appendOfflineArrival, syncOfflineManifest } from "./queue";
import { saveOfflineManifest } from "./storage";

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
