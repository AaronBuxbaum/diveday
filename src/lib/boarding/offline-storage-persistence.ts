"use client";
import { type OfflineBlobStore, offlineBlobStore } from "./offline-blob-store";

/**
 * Whether this device agreed to keep the saved boats. IndexedDB, in a browser
 * tab and in the Deck's WKWebView alike, may be evicted when the device runs
 * low on space unless the page asked and was granted persistence. The store
 * asks once, after the first saved copy, and keeps the answer so the Deck can
 * say plainly when it was refused (ADR 20260804-ios-native-shell).
 */
export type OfflineStoragePersistence = "granted" | "refused";

/** Claimed before asking, so two saves in one moment ask once. Never shown. */
const ASKING = "asking";

let askedIn: OfflineBlobStore | undefined;

/**
 * Asks once per device and never rejects; a context that cannot ask (the
 * service worker) leaves it for the page.
 */
export async function askToKeepOfflineCopiesOnce(): Promise<void> {
  // `persist` is page-only: the worker's StorageManager has none.
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (!storage || !("persist" in storage) || typeof storage.persist !== "function") return;
  const persist = (storage.persist as () => Promise<boolean>).bind(storage);
  const store = offlineBlobStore();
  if (askedIn === store) return;
  askedIn = store;
  try {
    const claimed = await store.updateMeta("storage-persistence", (previous) =>
      previous === undefined ? ASKING : undefined,
    );
    if (claimed !== ASKING) return;
    const granted = await persist().catch(() => false);
    await store.writeMeta("storage-persistence", granted ? "granted" : "refused");
  } catch {
    // Storage that cannot answer now is asked again on the next page load.
  }
}

/** The recorded answer, or undefined before the first saved copy or while asking. */
export async function offlineStoragePersistence(): Promise<OfflineStoragePersistence | undefined> {
  const value = await offlineBlobStore().readMeta("storage-persistence");
  return value === "granted" || value === "refused" ? value : undefined;
}
