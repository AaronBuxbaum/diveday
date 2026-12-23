import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { memoryBlobStore } from "@/test/offline-memory-blob-store";
import { MANIFEST_TRIP_FACTS } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { type OfflineBlobStore, setOfflineBlobStore } from "./blob-store";
import { saveOfflineManifest } from "./storage";
import { offlineStoragePersistence } from "./storage-persistence";

/**
 * The Deck in WKWebView keeps its saved boats in IndexedDB, which iOS may
 * evict. After the first saved copy the store asks once to keep it, and
 * records the answer so the Deck can say plainly when it was refused.
 */

const tripId = "11111111-1111-1111-1111-111111111111";

function payload(id = tripId): OfflineManifestPayload {
  return {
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
          id,
          title: "Two-Tank Reef",
          startsAt: "2026-08-01T13:00:00.000Z",
          endsAt: "2026-08-01T16:30:00.000Z",
          plannedDives: 2,
        },
        checkpoint: "departure",
        crew: [],
        divers: [],
        summary: {
          totalDivers: 0,
          ready: 0,
          blocked: 0,
          boarded: 0,
          notBoarded: 0,
          notBackAboard: 0,
          awaiting: 0,
          unaccountedFor: 0,
          overCapacity: 0,
          overBoatCapacity: 0,
          notHere: 0,
        },
      },
    ],
  };
}

let store: OfflineBlobStore;

beforeEach(() => {
  store = memoryBlobStore();
  setOfflineBlobStore(store);
});
afterEach(() => {
  setOfflineBlobStore(undefined);
  vi.unstubAllGlobals();
});

function stubPersist(granted: boolean) {
  const persist = vi.fn(async () => granted);
  vi.stubGlobal("navigator", { ...globalThis.navigator, storage: { persist } });
  return persist;
}

describe("asking to keep the saved boats", () => {
  it("asks once after the first saved copy and records a refusal", async () => {
    const persist = stubPersist(false);
    expect(await offlineStoragePersistence()).toBeUndefined();
    await saveOfflineManifest(payload());
    await vi.waitFor(async () => expect(await offlineStoragePersistence()).toBe("refused"));
    await saveOfflineManifest(payload("33333333-3333-3333-3333-333333333333"));
    await saveOfflineManifest(payload());
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("records a grant", async () => {
    stubPersist(true);
    await saveOfflineManifest(payload());
    await vi.waitFor(async () => expect(await offlineStoragePersistence()).toBe("granted"));
  });

  it("asks once when two copies save at the same moment", async () => {
    const persist = stubPersist(false);
    await Promise.all([
      saveOfflineManifest(payload()),
      saveOfflineManifest(payload("33333333-3333-3333-3333-333333333333")),
    ]);
    await vi.waitFor(async () => expect(await offlineStoragePersistence()).toBe("refused"));
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next page when the first page left before the browser answered", async () => {
    const leftUnanswered = vi.fn(() => new Promise<boolean>(() => {}));
    vi.stubGlobal("navigator", { ...globalThis.navigator, storage: { persist: leftUnanswered } });
    await saveOfflineManifest(payload());
    await vi.waitFor(() => expect(leftUnanswered).toHaveBeenCalledOnce());

    vi.resetModules();
    const nextPage = {
      ...(await import("./blob-store")),
      ...(await import("./storage")),
      ...(await import("./storage-persistence")),
    };
    nextPage.setOfflineBlobStore(store);
    const persist = stubPersist(false);
    await nextPage.saveOfflineManifest(payload());
    await vi.waitFor(async () =>
      expect(await nextPage.offlineStoragePersistence()).toBe("refused"),
    );
    expect(persist).toHaveBeenCalledOnce();
  });

  it("records nothing where the browser cannot ask, such as the service worker", async () => {
    vi.stubGlobal("navigator", { ...globalThis.navigator, storage: undefined });
    await saveOfflineManifest(payload());
    expect(await offlineStoragePersistence()).toBeUndefined();
  });

  it("never fails the save when the question throws", async () => {
    vi.stubGlobal("navigator", {
      ...globalThis.navigator,
      storage: { persist: vi.fn(async () => Promise.reject(new Error("denied"))) },
    });
    await expect(saveOfflineManifest(payload())).resolves.toBeDefined();
    await vi.waitFor(async () => expect(await offlineStoragePersistence()).toBe("refused"));
  });
});
