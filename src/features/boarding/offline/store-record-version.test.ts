// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { OFFLINE_MANIFEST_RECORD_VERSION } from "@/lib/boarding/offline-manifests";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { offlineBlobStore } from "./blob-store";
import { loadOfflineManifest, saveOfflineManifest } from "./storage";

afterEach(
  () =>
    new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase("diveday-offline-manifests");
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    }),
);

describe("loadOfflineManifest", () => {
  it("refuses a copy sealed under the previous record version", async () => {
    const { shop, manifests } = snapshot();
    const envelope = await saveOfflineManifest({ shop, manifests });
    const tripId = envelope.snapshot.manifests[0]?.trip.id ?? "";
    const store = offlineBlobStore();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(
          `${OFFLINE_MANIFEST_RECORD_VERSION - 1}:${tripId}`,
        ),
      },
      await store.encryptionKey(),
      new TextEncoder().encode(JSON.stringify(envelope)),
    );
    const stored = await store.readRecord(tripId);
    if (!stored) throw new Error("the fresh save wrote no record");
    await store.writeRecord({ ...stored, iv: iv.buffer, ciphertext });

    await expect(loadOfflineManifest(tripId)).rejects.toThrow();
  });
});
