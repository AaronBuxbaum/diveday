import type {
  OfflineBlobStore,
  OfflineMetaName,
  SealedManifestRecord,
} from "@/features/boarding/offline/blob-store";

/**
 * An adapter that keeps everything in this JavaScript context: the second
 * implementation the contract runs against, and the store a test swaps in.
 * Every method finishes its read and write in one synchronous step, so the
 * atomic operations are atomic by construction.
 */
export function memoryBlobStore(): OfflineBlobStore {
  let key: Promise<CryptoKey> | undefined;
  const records = new Map<string, SealedManifestRecord>();
  const meta = new Map<OfflineMetaName, unknown>();
  return {
    encryptionKey: () => {
      key ??= crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
      return key;
    },
    readRecord: async (tripId) => records.get(tripId),
    recordIds: async () => [...records.keys()],
    writeRecord: async (record, { whenTenantRound } = {}) => {
      if (
        whenTenantRound !== undefined &&
        meta.get("tenant-verification-round") !== whenTenantRound
      )
        return false;
      records.set(record.tripId, record);
      return true;
    },
    deleteRecord: async (tripId, { when } = {}) => {
      if (when && !when(records.get(tripId), meta.get("tenant-verification-round"))) return false;
      records.delete(tripId);
      return true;
    },
    readMeta: async (name) => meta.get(name),
    writeMeta: async (name, value) => {
      if (value === undefined) meta.delete(name);
      else meta.set(name, value);
    },
    updateMeta: async (name, next) => {
      const value = next(meta.get(name));
      if (value !== undefined) meta.set(name, value);
      return value;
    },
  };
}
