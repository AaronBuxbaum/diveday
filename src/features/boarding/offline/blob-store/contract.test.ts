// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { indexedDbBlobStore } from "./indexeddb";
import { type OfflineBlobStore, OfflineStorageBlocked, type SealedManifestRecord } from "./port";

/**
 * What every adapter must do. A native adapter joins the list below and
 * passes the same cases before the shell may use it.
 */
const ADAPTERS: Array<[string, () => OfflineBlobStore]> = [
  ["IndexedDB", indexedDbBlobStore],
  ["memory", memoryBlobStore],
];

afterEach(
  () =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error("failed to reset IndexedDB"));
    }),
);

function record(tripId: string, overrides: Partial<SealedManifestRecord> = {}) {
  return {
    tripId,
    version: 1,
    expiresAt: "2026-08-02T00:00:00.000Z",
    shopSlug: "blue-mantis",
    pendingEvents: 0,
    iv: new Uint8Array(12).buffer as ArrayBuffer,
    ciphertext: new Uint8Array([1, 2, 3]).buffer as ArrayBuffer,
    ...overrides,
  } satisfies SealedManifestRecord;
}

describe.each(ADAPTERS)("the %s blob store", (_name, make) => {
  it("keeps one key: concurrent first callers get the same one, and it opens what it sealed", async () => {
    const store = make();
    const [first, second] = await Promise.all([store.encryptionKey(), store.encryptionKey()]);
    const iv = new Uint8Array(12);
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      first,
      new TextEncoder().encode("Nora Quinn"),
    );
    const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, second, sealed);
    expect(new TextDecoder().decode(opened)).toBe("Nora Quinn");
    expect(first.extractable).toBe(false);
  });

  it("writes, reads, lists and deletes a record with its bytes intact", async () => {
    const store = make();
    expect(await store.readRecord("trip-a")).toBeUndefined();
    expect(await store.writeRecord(record("trip-a"))).toBe(true);
    expect(await store.writeRecord(record("trip-b", { pendingEvents: 2 }))).toBe(true);
    const read = await store.readRecord("trip-b");
    expect(read?.pendingEvents).toBe(2);
    expect([...new Uint8Array(read?.ciphertext ?? new ArrayBuffer(0))]).toEqual([1, 2, 3]);
    expect((await store.recordIds()).sort()).toEqual(["trip-a", "trip-b"]);
    expect(await store.deleteRecord("trip-a")).toBe(true);
    expect(await store.recordIds()).toEqual(["trip-b"]);
  });

  it("writes under a tenant round only while that round is still the newest", async () => {
    const store = make();
    expect(await store.writeRecord(record("trip-a"), { whenTenantRound: 1 })).toBe(false);
    await store.updateMeta("tenant-verification-round", () => 1);
    expect(await store.writeRecord(record("trip-a"), { whenTenantRound: 1 })).toBe(true);
    await store.updateMeta("tenant-verification-round", () => 2);
    expect(
      await store.writeRecord(record("trip-a", { pendingEvents: 5 }), { whenTenantRound: 1 }),
    ).toBe(false);
    expect((await store.readRecord("trip-a"))?.pendingEvents).toBe(0);
  });

  it("deletes conditionally from the record and round it read in the same step", async () => {
    const store = make();
    await store.writeRecord(record("trip-a", { pendingEvents: 1 }));
    await store.updateMeta("tenant-verification-round", () => 7);
    const seen: unknown[] = [];
    const refused = await store.deleteRecord("trip-a", {
      when: (stored, round) => {
        seen.push(stored?.pendingEvents, round);
        return stored?.pendingEvents === 0;
      },
    });
    expect(refused).toBe(false);
    expect(seen).toEqual([1, 7]);
    expect(await store.readRecord("trip-a")).toBeDefined();
    expect(await store.deleteRecord("trip-a", { when: (_stored, round) => round === 7 })).toBe(
      true,
    );
    expect(await store.readRecord("trip-a")).toBeUndefined();
  });

  it("hands `when` an absent record as undefined rather than skipping it", async () => {
    const store = make();
    let called = false;
    const deleted = await store.deleteRecord("missing", {
      when: (stored) => {
        called = true;
        return stored !== undefined;
      },
    });
    expect(called).toBe(true);
    expect(deleted).toBe(false);
  });

  it("keeps meta values, removes one on undefined, and updates atomically", async () => {
    const store = make();
    expect(await store.readMeta("discarded-pending-roll-call")).toBeUndefined();
    await store.writeMeta("discarded-pending-roll-call", [{ noticeId: "n1" }]);
    expect(await store.readMeta("discarded-pending-roll-call")).toEqual([{ noticeId: "n1" }]);
    await store.writeMeta("discarded-pending-roll-call", undefined);
    expect(await store.readMeta("discarded-pending-roll-call")).toBeUndefined();

    const rounds = await Promise.all(
      [1, 2, 3].map(() =>
        store.updateMeta("tenant-verification-round", (previous) =>
          typeof previous === "number" ? previous + 1 : 1,
        ),
      ),
    );
    expect(rounds.sort()).toEqual([1, 2, 3]);
    expect(await store.updateMeta("tenant-verification-round", () => undefined)).toBeUndefined();
    expect(await store.readMeta("tenant-verification-round")).toBe(3);
  });

  it("keeps meta apart from records", async () => {
    const store = make();
    await store.writeMeta("tenant-verification-round", 4);
    await store.writeRecord(record("tenant-verification-round"));
    expect(await store.readMeta("tenant-verification-round")).toBe(4);
    expect(await store.recordIds()).toEqual(["tenant-verification-round"]);
  });
});

describe("the IndexedDB blob store behind an older tab", () => {
  it("rejects with OfflineStorageBlocked while an older version stays open", async () => {
    const older = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("diveday-offline-manifests", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await expect(indexedDbBlobStore().recordIds()).rejects.toBeInstanceOf(OfflineStorageBlocked);
    } finally {
      older.close();
    }
  });
});
