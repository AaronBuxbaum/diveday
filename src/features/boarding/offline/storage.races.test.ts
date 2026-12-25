// @vitest-environment jsdom
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { nowDate } from "@/lib/time/clock";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { type OfflineBlobStore, setOfflineBlobStore } from "./blob-store";
import { appendOfflineRollCall, syncOfflineManifest } from "./queue";
import {
  acknowledgeDiscardedOfflineRecords,
  beginOfflineTenantVerificationRound,
  listOfflineManifests,
  loadOfflineManifest,
  persistEnvelope,
  purgeOfflineManifestsExceptShop,
  saveOfflineManifest,
  saveOfflineMedicalAlerts,
  wipeOfflineMedicalAlerts,
} from "./storage";
import { otherShopPayload, payload } from "./store.test-support";

const tripId = payload.manifests[0].trip.id;
const foreignTripId = otherShopPayload.manifests[0].trip.id;
const { bookingId } = payload.manifests[0].divers[0];
const server = setupServer();
let store: OfflineBlobStore;

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  store = memoryBlobStore();
  setOfflineBlobStore(store);
});
afterEach(() => {
  server.resetHandlers();
  setOfflineBlobStore(undefined);
});
afterAll(() => server.close());

function beforeSecondRead(change: () => Promise<unknown>, watched: Partial<OfflineBlobStore> = {}) {
  let reads = 0;
  setOfflineBlobStore({
    ...store,
    ...watched,
    readRecord: async (id) => {
      reads += 1;
      if (reads === 2) await change();
      return store.readRecord(id);
    },
  });
}

describe("another tab changes a copy while this one waits for its lock", () => {
  it.each([
    ["is gone", () => store.deleteRecord(foreignTripId)],
    [
      "now belongs to the signed-in shop",
      async () => {
        const copy = await loadOfflineManifest(foreignTripId);
        if (!copy) throw new Error("no copy");
        await persistEnvelope({ ...copy, snapshot: { ...copy.snapshot, shop: payload.shop } });
      },
    ],
    [
      "now holds a tap nobody has sent",
      () =>
        appendOfflineRollCall(foreignTripId, {
          bookingId: otherShopPayload.manifests[0].divers[0].bookingId,
          checkpoint: "departure",
          status: "boarded",
        }),
    ],
  ])("the purge asks for no delete when the copy %s", async (_case, change) => {
    await saveOfflineManifest(otherShopPayload);
    const round = await beginOfflineTenantVerificationRound();
    const purgeDelete = vi.fn(store.deleteRecord);
    beforeSecondRead(change, { deleteRecord: purgeDelete });
    expect(await purgeOfflineManifestsExceptShop(payload.shop.slug, round)).toEqual([]);
    expect(purgeDelete).not.toHaveBeenCalled();
  });

  const DANA = { personId: "p-dana", name: "Dana", savedAt: "2026-07-21T13:00:00.000Z" };
  const SAL = { ...DANA, personId: "p-sal", name: "Sal" };

  it("the wipe keeps words the signed-in person saved since", async () => {
    await saveOfflineManifest(payload);
    await persistEnvelope({ ...(await copyNow()), medicalAlertsSavedBy: DANA });
    beforeSecondRead(async () => {
      setOfflineBlobStore(store);
      await persistEnvelope({ ...(await copyNow()), medicalAlertsSavedBy: SAL });
    });
    await wipeOfflineMedicalAlerts(SAL.personId);
    expect((await copyNow()).medicalAlertsSavedBy).toEqual(SAL);
  });

  it("the wipe does not bring back a copy deleted since", async () => {
    await saveOfflineManifest(payload);
    await persistEnvelope({ ...(await copyNow()), medicalAlertsSavedBy: DANA });
    beforeSecondRead(() => store.deleteRecord(tripId));
    await wipeOfflineMedicalAlerts();
    expect(await store.readRecord(tripId)).toBeUndefined();
  });
});

async function copyNow(): Promise<OfflineManifestEnvelope> {
  const copy = await loadOfflineManifest(tripId);
  if (!copy) throw new Error("no copy");
  return copy;
}

it("the purge deletes another shop's copy that owes nothing, and leaves this shop's", async () => {
  await saveOfflineManifest(payload);
  await saveOfflineManifest(otherShopPayload);
  const round = await beginOfflineTenantVerificationRound();
  expect(await purgeOfflineManifestsExceptShop(payload.shop.slug, round)).toEqual([foreignTripId]);
  expect(await store.recordIds()).toEqual([tripId]);
});

it("lists a trip ending this very moment with those still to come, and one that ended after them", async () => {
  const startingAt = async (id: string, startsAt: string, endsAt: string) => {
    const [manifest] = payload.manifests;
    const trip = { ...manifest.trip, id, startsAt, endsAt };
    await saveOfflineManifest({ ...payload, manifests: [{ ...manifest, trip }] });
  };
  const at = (offset: number) => new Date(nowDate().getTime() + offset).toISOString();
  await startingAt("over", at(-9_000), at(-1));
  await startingAt("later", at(5_000), at(9_000));
  await startingAt("ending", at(-5_000), at(0));
  const listed = await listOfflineManifests();
  expect(listed.map(({ snapshot }) => snapshot.manifests[0].trip.id)).toEqual([
    "ending",
    "later",
    "over",
  ]);
});

describe("a verification that stops being the newest", () => {
  it.each([
    ["before it starts", 1],
    ["while the copies are listed", 2],
    ["while it waits for the lock", 3],
    ["at the delete itself", 4],
  ])("deletes nothing when it is superseded %s", async (_case, check) => {
    await saveOfflineManifest(otherShopPayload);
    const round = await beginOfflineTenantVerificationRound();
    let checks = 0;
    const isCurrent = () => {
      checks += 1;
      return checks < check;
    };
    expect(await purgeOfflineManifestsExceptShop(payload.shop.slug, round, { isCurrent })).toEqual(
      [],
    );
    expect(checks).toBe(check);
    expect(await store.readRecord(foreignTripId)).toBeDefined();
  });
});

describe("where the browser has locks", () => {
  const names: string[] = [];
  beforeEach(() => {
    names.length = 0;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (name: string, run: () => Promise<unknown>) => {
          names.push(name);
          return run();
        },
      },
    });
  });
  afterEach(() => Reflect.deleteProperty(navigator, "locks"));

  it("writes one trip's copy under that trip's lock, and the notices under their own", async () => {
    await saveOfflineManifest(payload);
    expect(names).toEqual([`diveday-offline-manifest:${tripId}`]);
    await acknowledgeDiscardedOfflineRecords([]);
    expect(names[1]).toBe("diveday-offline-manifest-discards");
  });
});

describe("a sync whose copy changed while DiveDay answered", () => {
  async function queueNote() {
    await saveOfflineManifest(payload);
    const queued = await appendOfflineRollCall(tripId, {
      bookingId,
      checkpoint: "departure",
      status: "not_boarded",
      note: "Back on the ladder",
    });
    return queued;
  }

  function answer(change: () => Promise<unknown>, body: object) {
    server.use(
      http.post("*/api/offline-manifests/sync", async () => {
        await change();
        return HttpResponse.json(body);
      }),
    );
  }

  const discarded = (queued: OfflineManifestEnvelope) => ({
    results: queued.events.map(({ clientEventId }) => ({
      clientEventId,
      status: "applied",
      noteDisposition: "discarded_erasure_cutoff",
    })),
  });

  it("leaves another shop's copy and its note alone", async () => {
    const queued = await queueNote();
    const shop = otherShopPayload.shop;
    answer(
      () => persistEnvelope({ ...queued, snapshot: { ...queued.snapshot, shop } }),
      discarded(queued),
    );
    await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "sync_unreachable" });
    expect(await copyNow()).toMatchObject({
      snapshot: { shop: { slug: shop.slug } },
      events: [{ note: "Back on the ladder", syncStatus: "pending" }],
    });
  });

  it("does not write back a copy deleted meanwhile", async () => {
    const queued = await queueNote();
    answer(() => store.deleteRecord(tripId), discarded(queued));
    await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "sync_unreachable" });
    expect(await store.readRecord(tripId)).toBeUndefined();
  });

  it("settles nothing when the copy goes right after the refresh was saved", async () => {
    const queued = await queueNote();
    const answered = {
      results: [{ clientEventId: queued.events[0].clientEventId, status: "applied" }],
    };
    answer(
      async () =>
        setOfflineBlobStore({
          ...store,
          writeRecord: async (record, options) => {
            const written = await store.writeRecord(record, options);
            await store.deleteRecord(record.tripId);
            return written;
          },
        }),
      withRefreshedSyncFrame(payload, answered, { events: queued.events }),
    );
    expect(await syncOfflineManifest(tripId)).toBeNull();
    expect(await store.readRecord(tripId)).toBeUndefined();
  });

  it.each([
    ["no snapshot id", { snapshotId: undefined }],
    [
      "another trip's roster beside this one",
      { manifests: [payload.manifests[0], otherShopPayload.manifests[0]] },
    ],
  ])("refuses a refreshed copy with %s, and keeps the tap", async (_case, broken) => {
    const queued = await queueNote();
    const framed = withRefreshedSyncFrame(payload, { results: [] }, { events: queued.events });
    const [fresh] = framed.refreshedManifests.payloads;
    answer(async () => undefined, {
      ...framed,
      refreshedManifests: { ...framed.refreshedManifests, payloads: [{ ...fresh, ...broken }] },
    });
    await expect(syncOfflineManifest(tripId)).rejects.toMatchObject({ code: "sync_unreachable" });
    expect((await copyNow()).events).toEqual(queued.events);
  });
});

it("saves medical alert words on no copy that is not there", async () => {
  const savedBy = { personId: "p", name: "Dana", savedAt: "2026-07-21T13:00:00.000Z" };
  expect(await saveOfflineMedicalAlerts(tripId, {}, savedBy)).toBeNull();
});
