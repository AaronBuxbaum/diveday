// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { RETENTION_DAYS } from "@/features/records/retention/rules";
import {
  OFFLINE_MANIFEST_MAX_RETENTION_MS,
  type OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { nowMs } from "@/lib/time/clock";
import { purgeAsVerifiedShop } from "@/test/offline-manifest-purge";
import { rawStoredRecord } from "@/test/offline-raw-record";
import { appendOfflineRollCall } from "./queue";
import {
  acknowledgeDiscardedOfflineRecords,
  listOfflineManifests,
  loadOfflineManifest,
  OFFLINE_MANIFEST_PENDING_GRACE_MS,
  readDiscardedOfflineRecords,
  saveOfflineManifest,
} from "./storage";
import {
  DAY_MS,
  EXPIRED_PAST_GRACE,
  FROZEN_MS,
  otherShopPayload,
  patchStoredExpiresAt,
  payload,
} from "./store.test-support";

// Expired one day inside the pending grace boundary, avoiding rounding ambiguity.
const EXPIRED_WITHIN_GRACE = new Date(
  FROZEN_MS - OFFLINE_MANIFEST_PENDING_GRACE_MS + DAY_MS,
).toISOString();

// A second, distinct trip departing earlier than `payload`'s, so the list's
// soonest-departure-first ordering (ADR 20260726-shopwide-offline-manifest-priming)
// has something real to sort against.
const earlierPayload: OfflineManifestPayload = {
  shop: payload.shop,
  manifests: [
    {
      ...payload.manifests[0],
      trip: {
        ...payload.manifests[0].trip,
        id: "33333333-3333-3333-3333-333333333333",
        title: "Wreck & Reef — Duane",
        startsAt: "2026-07-30T09:00:00.000Z",
        endsAt: "2026-07-30T12:30:00.000Z",
      },
    },
  ],
};

/** The raw stored row, to tell "deleted" apart from "not returned to a reader". */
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

describe("saveOfflineManifest", () => {
  it("still saves a fresh snapshot when the existing device record is corrupt or undecryptable", async () => {
    const tripId = payload.manifests[0].trip.id;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("diveday-offline-manifests");
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys");
        if (!db.objectStoreNames.contains("manifests")) {
          db.createObjectStore("manifests", { keyPath: "tripId" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("manifests", "readwrite");
        transaction.objectStore("manifests").put({
          tripId,
          expiresAt: new Date(nowMs() + 60 * 60 * 1000).toISOString(),
          iv: new Uint8Array(12).buffer,
          ciphertext: new Uint8Array([1, 2, 3, 4]).buffer,
        });
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });

    const envelope = await saveOfflineManifest(payload);
    expect(envelope.events).toEqual([]);

    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded?.snapshot.snapshotId).toBe(envelope.snapshot.snapshotId);
  });
});

describe("loadOfflineManifest", () => {
  it("keeps an expired record alive if it still has an unsynced pending event", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    const envelope = await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    expect(envelope.events[0].syncStatus).toBe("pending");

    // Simulate the retention window having passed while that change never
    // made it to the server — there's no delete button, so this must not
    // silently destroy the only record of it.
    // In the past relative to the frozen test clock (src/test/frozen-clock.ts)
    // that `nowDate()` reads in tests — real wall-clock time wouldn't reliably
    // be "in the past" relative to that frozen instant — and still inside the
    // pending-event grace window, which is what this exception is bounded by.
    await patchStoredExpiresAt(tripId, EXPIRED_WITHIN_GRACE);

    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.events).toHaveLength(1);
    expect(reloaded?.events[0].syncStatus).toBe("pending");
  });

  // The exception above needs an end: a
  // pending event can only reconcile under the shop that recorded it, so a
  // record whose shop never signs into this tablet again was kept forever —
  // and `/offline-manifest` has no auth gate, so "forever" means anyone
  // holding the tablet can read that shop's diver names, emergency contacts
  // and readiness/medical blockers with no session at all. Past the ceiling
  // the record goes, whatever is queued on it.
  it("discards an expired record past the pending-event ceiling even though the event never synced", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    await patchStoredExpiresAt(tripId, EXPIRED_PAST_GRACE);

    expect(await loadOfflineManifest(tripId)).toBeNull();
    // Gone from storage, not merely withheld from this one reader — the
    // finding is that the ciphertext stays decryptable on the device.
    expect(await rawStoredRecord(tripId)).toBeUndefined();
  });

  // Deleting unsynced evidence of who came back from a dive is its own harm,
  // so the loss is written down where a screen can report it — the delete
  // frequently happens with no page open at all (the service worker's push
  // refresh, the staff layout's auto-save).
  it("writes down what it discarded, and nothing about the divers on it", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    await patchStoredExpiresAt(tripId, EXPIRED_PAST_GRACE);
    await loadOfflineManifest(tripId);

    const discarded = await readDiscardedOfflineRecords();
    expect(discarded).toMatchObject([
      {
        tripId,
        tripTitle: payload.manifests[0].trip.title,
        shopName: payload.shop.name,
        shopSlug: payload.shop.slug,
        pendingEvents: 1,
        discardedAt: new Date(FROZEN_MS).toISOString(),
      },
    ]);

    // Adversarial: the notice must not quietly re-retain the roster the
    // discard exists to remove. Nothing personal survives the delete — not the
    // diver, not their emergency contact, not the booking id that points at
    // them, not the note a captain typed.
    const serialized = JSON.stringify(discarded);
    for (const leak of [
      payload.manifests[0].divers[0].fullName,
      payload.manifests[0].divers[0].emergencyContactName,
      payload.manifests[0].divers[0].emergencyContactPhone ?? "",
      payload.manifests[0].divers[0].bookingId,
      "left with the shore boat",
    ]) {
      expect(serialized).not.toContain(leak);
    }

    // It survives a reload — a captain who never opened the shell that day
    // still hears about it — until someone acknowledges it.
    expect(await readDiscardedOfflineRecords()).toHaveLength(1);
    await acknowledgeDiscardedOfflineRecords(await readDiscardedOfflineRecords());
    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });

  it("says nothing when an expired record with no pending events is cleaned up", async () => {
    // The ordinary retention delete is not a loss: there was no unsynced
    // evidence on it. A notice for every routine expiry would be noise on the
    // one surface that must stay quiet enough to be read.
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    await patchStoredExpiresAt(tripId, EXPIRED_PAST_GRACE);

    expect(await loadOfflineManifest(tripId)).toBeNull();
    expect(await readDiscardedOfflineRecords()).toEqual([]);
  });

  it("deletes an expired record once it has no unsynced pending events", async () => {
    const tripId = payload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    // Well before the frozen test clock (src/test/frozen-clock.ts) that
    // `nowDate()` reads in tests — using real wall-clock time here wouldn't
    // reliably be "in the past" relative to that frozen instant.
    await patchStoredExpiresAt(tripId, "2020-01-01T00:00:00.000Z");

    const reloaded = await loadOfflineManifest(tripId);
    expect(reloaded).toBeNull();
  });
});

describe("listOfflineManifests", () => {
  it("returns every saved trip, soonest departure first", async () => {
    await saveOfflineManifest(payload);
    await saveOfflineManifest(earlierPayload);

    const list = await listOfflineManifests();
    expect(list.map((envelope) => envelope.snapshot.manifests[0].trip.id)).toEqual([
      earlierPayload.manifests[0].trip.id,
      payload.manifests[0].trip.id,
    ]);
  });

  it("omits an expired record with no unsynced pending event", async () => {
    await saveOfflineManifest(payload);
    await saveOfflineManifest(earlierPayload);
    await patchStoredExpiresAt(payload.manifests[0].trip.id, "2020-01-01T00:00:00.000Z");

    const list = await listOfflineManifests();
    expect(list.map((envelope) => envelope.snapshot.manifests[0].trip.id)).toEqual([
      earlierPayload.manifests[0].trip.id,
    ]);
  });

  it("keeps an expired record with a still-pending event, same as loadOfflineManifest", async () => {
    await saveOfflineManifest(payload);
    const tripId = payload.manifests[0].trip.id;
    await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    await patchStoredExpiresAt(tripId, EXPIRED_WITHIN_GRACE);

    const list = await listOfflineManifests();
    expect(list.map((envelope) => envelope.snapshot.manifests[0].trip.id)).toEqual([tripId]);
  });

  // The ceiling is enforced in loadOfflineManifest, which this reads every
  // record through, so *opening the shell* is enough to clear a past-ceiling
  // record: no session, no network, no purge pass, nobody signing in. That is
  // what makes the bound hold on the tablet the original shop never touches
  // again.
  it("drops a past-ceiling pending record on an ordinary read, with no session involved", async () => {
    await saveOfflineManifest(payload);
    await saveOfflineManifest(earlierPayload);
    const tripId = payload.manifests[0].trip.id;
    await appendOfflineRollCall(tripId, {
      bookingId: payload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "not_boarded",
    });
    await patchStoredExpiresAt(tripId, EXPIRED_PAST_GRACE);

    const list = await listOfflineManifests();
    expect(list.map((envelope) => envelope.snapshot.manifests[0].trip.id)).toEqual([
      earlierPayload.manifests[0].trip.id,
    ]);
    expect(await rawStoredRecord(tripId)).toBeUndefined();
    expect(await readDiscardedOfflineRecords()).toHaveLength(1);
  });

  it("returns an empty list when nothing has been saved on this device", async () => {
    expect(await listOfflineManifests()).toEqual([]);
  });

  it("sorts a retained past trip behind every upcoming one, even though its startsAt is earlier", async () => {
    // Ended two days ago — well within its 7-day post-trip retention window
    // (still a legitimately retained record, not expired), but a plain
    // ascending startsAt sort would still put it first, exactly the ordering
    // bug this test guards against. It should trail every trip still ahead
    // of it, not lead the list.
    const twoDaysAgo = FROZEN_MS - 2 * 24 * 60 * 60 * 1000;
    const pastPayload: OfflineManifestPayload = {
      ...payload,
      manifests: [
        {
          ...payload.manifests[0],
          trip: {
            ...payload.manifests[0].trip,
            id: "55555555-5555-5555-5555-555555555555",
            title: "Last Week's Reef Trip",
            startsAt: new Date(twoDaysAgo - 3 * 60 * 60 * 1000).toISOString(),
            endsAt: new Date(twoDaysAgo).toISOString(),
          },
        },
      ],
    };
    await saveOfflineManifest(payload);
    await saveOfflineManifest(earlierPayload);
    await saveOfflineManifest(pastPayload);

    const list = await listOfflineManifests();
    expect(list.map((envelope) => envelope.snapshot.manifests[0].trip.id)).toEqual([
      earlierPayload.manifests[0].trip.id,
      payload.manifests[0].trip.id,
      pastPayload.manifests[0].trip.id,
    ]);
  });
});

describe("purgeOfflineManifestsExceptShop", () => {
  it("deletes every device record whose shop doesn't match, keeping the caller's own shop intact", async () => {
    await saveOfflineManifest(payload);
    await saveOfflineManifest(otherShopPayload);

    expect(await purgeAsVerifiedShop(payload.shop.slug)).toHaveLength(1);

    const remaining = await listOfflineManifests();
    expect(remaining.map((envelope) => envelope.snapshot.shop.slug)).toEqual([payload.shop.slug]);
    expect(await loadOfflineManifest(otherShopPayload.manifests[0].trip.id)).toBeNull();
    expect(await loadOfflineManifest(payload.manifests[0].trip.id)).not.toBeNull();
  });

  it("is a no-op when every saved record already belongs to the given shop", async () => {
    await saveOfflineManifest(payload);
    await saveOfflineManifest(earlierPayload);

    expect(await purgeAsVerifiedShop(payload.shop.slug)).toEqual([]);

    const remaining = await listOfflineManifests();
    expect(remaining).toHaveLength(2);
  });

  // This is the delete pass, and a slug that
  // matches *no* saved record is a slug that matches every one of them — so
  // `""`/`undefined`/`null` wiped the device, the signed-in shop's own copies
  // included, on a boat, with no page open to say so. The guard lives here
  // rather than at the two call sites because a caller-side check only ever
  // protects the callers that remember to write one, and the two that existed
  // already disagreed: the offline shell validated the slug, while the shop
  // layout's auto-save reached this through a cast of an unparsed
  // `response.json()`.
  it.each([
    ["an empty string", ""],
    ["undefined", undefined],
    ["null", null],
  ])("refuses %s and deletes nothing, this device's own shop included", async (_label, slug) => {
    await saveOfflineManifest(payload);
    await saveOfflineManifest(otherShopPayload);

    // The wrong type is the whole point: this is exactly what a caller reading an
    // unvalidated body hands over, and `pnpm typecheck` cannot see it.
    // @ts-expect-error an unvalidated body can hold null or nothing where the slug belongs
    await purgeAsVerifiedShop(slug);

    const remaining = await listOfflineManifests();
    expect(remaining.map((envelope) => envelope.snapshot.shop.slug).sort()).toEqual(
      [payload.shop.slug, otherShopPayload.shop.slug].sort(),
    );
  });

  it("preserves another shop's record if it still holds an unsynced roll-call event", async () => {
    // That event can't reconcile under this (different) shop's session — the
    // server would look it up against the wrong tenant — so deleting it here
    // would destroy the only copy of that evidence for good instead of
    // leaving it to resolve the next time the original shop's own session
    // runs a purge pass.
    await saveOfflineManifest(payload);
    await saveOfflineManifest(otherShopPayload);
    await appendOfflineRollCall(otherShopPayload.manifests[0].trip.id, {
      bookingId: otherShopPayload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "boarded",
    });

    await purgeAsVerifiedShop(payload.shop.slug);

    const preserved = await loadOfflineManifest(otherShopPayload.manifests[0].trip.id);
    expect(preserved).not.toBeNull();
    expect(preserved?.events[0].syncStatus).toBe("pending");
  });

  // The other half of that reprieve. The
  // preserved record above belongs to a shop that may never sign into this
  // tablet again, and `/offline-manifest` has no auth gate — so "preserved
  // until they come back" was, for that device, "readable by whoever is
  // holding it, forever". Past the ceiling it goes even here, and the purge
  // inherits that from loadOfflineManifest rather than repeating the rule.
  it("deletes another shop's past-ceiling record despite its unsynced event, and says what it lost", async () => {
    const foreignTripId = otherShopPayload.manifests[0].trip.id;
    await saveOfflineManifest(payload);
    await saveOfflineManifest(otherShopPayload);
    await appendOfflineRollCall(foreignTripId, {
      bookingId: otherShopPayload.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "boarded",
    });
    await patchStoredExpiresAt(foreignTripId, EXPIRED_PAST_GRACE);

    await purgeAsVerifiedShop(payload.shop.slug);

    expect(await rawStoredRecord(foreignTripId)).toBeUndefined();
    expect(await readDiscardedOfflineRecords()).toMatchObject([
      { tripId: foreignTripId, shopName: otherShopPayload.shop.name, pendingEvents: 1 },
    ]);
    // This shop's own copy is untouched: the ceiling is about age, not tenancy.
    expect(await loadOfflineManifest(payload.manifests[0].trip.id)).not.toBeNull();
  });
});

// Both ends of the device-held evidence retention window are checked.
describe("OFFLINE_MANIFEST_PENDING_GRACE_MS", () => {
  it("outlasts the longest a copy is meant to live, so real trips get their chance to sync", async () => {
    expect(OFFLINE_MANIFEST_PENDING_GRACE_MS).toBeGreaterThanOrEqual(
      OFFLINE_MANIFEST_MAX_RETENTION_MS,
    );
  });

  it("stays inside the shortest window the retention table gives a device-held artifact", async () => {
    // `push_subscriptions` (30 days) is the closest analogue in
    // `src/features/records/retention/rules.ts`: a device credential, useful only while its trip
    // is near, "pure blast radius" afterwards. A dock copy holds emergency
    // contacts and medical blockers on a shared tablet, so its grace period
    // has no business being more generous than that.
    expect(OFFLINE_MANIFEST_PENDING_GRACE_MS).toBeLessThanOrEqual(
      RETENTION_DAYS.push_subscriptions * DAY_MS,
    );
  });
});
