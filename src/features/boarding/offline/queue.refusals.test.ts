// @vitest-environment jsdom
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nowDate } from "@/lib/time/clock";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { setOfflineBlobStore } from "./blob-store";
import {
  appendOfflineArrival,
  appendOfflineChecklistCheck,
  appendOfflineRollCall,
  syncOfflineManifest,
  syncResponse,
} from "./queue";
import { loadOfflineManifest, persistEnvelope, saveOfflineManifest } from "./storage";
import { payload } from "./store.test-support";

const [manifest] = payload.manifests;
const tripId = manifest.trip.id;
const { bookingId } = manifest.divers[0];
const crewPersonId = manifest.crew[0].id;
const boarded = { checkpoint: "departure", status: "boarded" } as const;
const withChecklist = {
  ...payload,
  checklist: { items: [{ id: "item-o2", label: "Emergency oxygen aboard" }] },
};

beforeEach(() => setOfflineBlobStore(memoryBlobStore()));
afterEach(() => setOfflineBlobStore(undefined));

it("records nothing, and sends nothing, with no copy on this phone", async () => {
  const unavailable = { code: "unavailable" };
  await expect(appendOfflineRollCall(tripId, { bookingId, ...boarded })).rejects.toMatchObject(
    unavailable,
  );
  await expect(
    appendOfflineChecklistCheck(tripId, {
      checklistItemId: "item-o2",
      status: "checked",
      note: null,
    }),
  ).rejects.toMatchObject(unavailable);
  await expect(
    appendOfflineArrival(tripId, { bookingId, status: "arrived" }),
  ).rejects.toMatchObject(unavailable);
  expect(await syncOfflineManifest(tripId)).toBeNull();
});

it("records nothing new on an expired copy it keeps only for its unsent taps", async () => {
  await saveOfflineManifest(withChecklist);
  const queued = await appendOfflineRollCall(tripId, { bookingId, ...boarded });
  const expiresAt = nowDate().toISOString();
  await persistEnvelope({ ...queued, snapshot: { ...queued.snapshot, expiresAt } });
  const expired = { code: "expired" };
  await expect(appendOfflineRollCall(tripId, { crewPersonId, ...boarded })).rejects.toMatchObject(
    expired,
  );
  await expect(
    appendOfflineChecklistCheck(tripId, {
      checklistItemId: "item-o2",
      status: "checked",
      note: null,
    }),
  ).rejects.toMatchObject(expired);
  await expect(
    appendOfflineArrival(tripId, { bookingId, status: "arrived" }),
  ).rejects.toMatchObject(expired);
  const kept = await loadOfflineManifest(tripId);
  expect(kept?.events).toEqual(queued.events);
  expect([kept?.checklistEvents, kept?.arrivalEvents]).toEqual([[], []]);
});

it("refuses a check on an item this copy does not list", async () => {
  await saveOfflineManifest(withChecklist);
  await expect(
    appendOfflineChecklistCheck(tripId, {
      checklistItemId: "item-radio",
      status: "checked",
      note: null,
    }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect((await loadOfflineManifest(tripId))?.checklistEvents).toEqual([]);
});

it("takes a presence-only mark for a diver and never for crew", async () => {
  await saveOfflineManifest(payload);
  await expect(
    appendOfflineRollCall(tripId, { crewPersonId, ...boarded, physicalPresenceOnly: true }),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect((await loadOfflineManifest(tripId))?.events).toEqual([]);
});

it("keeps the id and time a replayed tap brings, and gives a new one its own", async () => {
  await saveOfflineManifest(payload);
  const occurredAt = "2026-07-21T12:00:00.000Z";
  await appendOfflineRollCall(tripId, {
    bookingId,
    ...boarded,
    clientEventId: "first",
    occurredAt,
  });
  const { events } = await appendOfflineRollCall(tripId, { bookingId, ...boarded });
  expect(events[0]).toMatchObject({ clientEventId: "first", occurredAt });
  expect(events[1].clientEventId).toMatch(/^[0-9a-f-]{36}$/);
});

describe("the server's proof that this roster was seen", () => {
  const rollCallWitnesses = {
    [`seat:${bookingId}:departure`]: "seat-proof",
    [`crew:${crewPersonId}:departure`]: "crew-proof",
  };

  it("rides with the tap, on the copy's own meeting day or the first", async () => {
    await saveOfflineManifest({ ...payload, rollCallWitnesses });
    const first = await appendOfflineRollCall(tripId, { bookingId, ...boarded });
    expect(first.events[0]).toMatchObject({ rollCallWitness: "seat-proof", meetingDay: 0 });
    await saveOfflineManifest({ ...payload, rollCallWitnesses, rollCallMeetingDay: 2 });
    const later = await appendOfflineRollCall(tripId, { crewPersonId, ...boarded });
    expect(later.events[1]).toMatchObject({ rollCallWitness: "crew-proof", meetingDay: 2 });
  });

  it("stays off a tap made against another copy", async () => {
    await saveOfflineManifest({ ...payload, rollCallWitnesses });
    const { events } = await appendOfflineRollCall(tripId, {
      bookingId,
      ...boarded,
      snapshotId: "an-older-copy",
    });
    expect(events[0].snapshotId).toBe("an-older-copy");
    expect(events[0]).not.toHaveProperty("rollCallWitness");
    expect(events[0]).not.toHaveProperty("meetingDay");
  });
});

describe("reading the sync's answer", () => {
  it.each([[null], [{}], [{ results: "applied" }]])("reads no answer in %j", (body) => {
    expect(syncResponse(body)).toBeNull();
  });

  it("skips an answer that names no tap", () => {
    const named = { clientEventId: "tap-1", status: "applied" };
    expect(syncResponse({ results: [{ status: "applied" }, named] })?.results).toEqual([named]);
  });
});

describe("a sync answered for another person at this device", () => {
  const server = setupServer();
  beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
  afterAll(() => server.close());

  it("takes the last person's medical alert words off the other boats' copies too", async () => {
    const other = { ...manifest, trip: { ...manifest.trip, id: "another-boat" } };
    const medicalAlertsSavedBy = {
      personId: "p-dana",
      name: "Dana",
      savedAt: nowDate().toISOString(),
    };
    const saved = await saveOfflineManifest({ ...payload, manifests: [other] });
    await persistEnvelope({ ...saved, medicalAlertsSavedBy });
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(tripId, { bookingId, ...boarded });
    server.use(
      http.post("*/api/offline-manifests/sync", () =>
        HttpResponse.json(withRefreshedSyncFrame(payload, { results: [] })),
      ),
    );
    await syncOfflineManifest(tripId);
    expect((await loadOfflineManifest("another-boat"))?.medicalAlertsSavedBy).toBeUndefined();
  });
});

describe("a check and an arrival DiveDay answers in words this phone does not know", () => {
  const server = setupServer();
  beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
  afterAll(() => server.close());

  it("both stay waiting, with no review asked", async () => {
    await saveOfflineManifest(withChecklist);
    await appendOfflineArrival(tripId, { bookingId, status: "arrived" });
    const queued = await appendOfflineChecklistCheck(tripId, {
      checklistItemId: "item-o2",
      status: "checked",
      note: null,
    });
    const results = [...queued.arrivalEvents, ...queued.checklistEvents].map(
      ({ clientEventId }) => ({ clientEventId, status: "shelved" }),
    );
    server.use(
      http.post("*/api/offline-manifests/sync", () =>
        HttpResponse.json(withRefreshedSyncFrame(withChecklist, { results })),
      ),
    );
    const synced = await syncOfflineManifest(tripId);
    expect(synced?.arrivalEvents).toEqual(queued.arrivalEvents);
    expect(synced?.checklistEvents).toEqual(queued.checklistEvents);
  });
});
