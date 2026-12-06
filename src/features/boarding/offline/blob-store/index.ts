"use client";
import { indexedDbBlobStore } from "./indexeddb";
import type { OfflineBlobStore } from "./port";

export {
  type OfflineBlobStore,
  type OfflineMetaName,
  OfflineStorageBlocked,
  type SealedManifestRecord,
} from "./port";

let active: OfflineBlobStore | undefined;

export function offlineBlobStore(): OfflineBlobStore {
  active ??= indexedDbBlobStore();
  return active;
}

/** Swap the adapter: the native shell's store, or a test's. `undefined` goes back to IndexedDB. */
export function setOfflineBlobStore(store: OfflineBlobStore | undefined): void {
  active = store;
}
