"use client";
import { fieldOf } from "@/lib/platform/unknown-value";
import { type OfflineBlobStore, offlineBlobStore } from "./blob-store";

/**
 * IndexedDB may be evicted on a full device unless persistence was granted. Asked after a
 * saved copy until it answers, and kept so the Deck can say it was refused (ADR 20260804-ios-native-shell).
 */
export type OfflineStoragePersistence = "granted" | "refused";

let askedIn: OfflineBlobStore | undefined;

export async function askToKeepOfflineCopiesOnce(): Promise<void> {
  // `persist` is page-only.
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  const persist = fieldOf(storage, "persist");
  if (typeof persist !== "function") return;
  const store = offlineBlobStore();
  if (askedIn === store) return;
  askedIn = store;
  try {
    if ((await offlineStoragePersistence()) !== undefined) return;
    const granted: unknown = await Promise.resolve(Reflect.apply(persist, storage, [])).catch(
      () => false,
    );
    await store.writeMeta("storage-persistence", granted === true ? "granted" : "refused");
  } catch {
    // Storage that cannot answer now is asked again on the next page load.
  }
}

export async function offlineStoragePersistence(): Promise<OfflineStoragePersistence | undefined> {
  const value = await offlineBlobStore().readMeta("storage-persistence");
  return value === "granted" || value === "refused" ? value : undefined;
}
