/**
 * Where this device keeps its sealed copies of departures and the key that
 * opens them (ADR 20260804-ios-native-shell). The manifest store
 * (`src/features/boarding/offline/`) owns the format, the encryption and
 * every rule about what a copy may hold; an adapter only keeps bytes and
 * answers the few compare-and-write steps that must be atomic. IndexedDB is
 * the web adapter. The key stays page-side, a non-extractable CryptoKey in
 * IndexedDB, on every adapter: a native adapter keeps only sealed records and
 * small values in the app's own files and takes the key from IndexedDB, so no
 * native code ever holds key bytes. Every adapter passes `contract.test.ts`.
 */

/** One sealed departure. The plaintext fields are non-name metadata the store rechecks without decrypting. */
export type SealedManifestRecord = {
  tripId: string;
  version: number;
  expiresAt: string;
  shopSlug?: string;
  pendingEvents: number;
  iv: ArrayBuffer;
  ciphertext: ArrayBuffer;
};

/** Small device-local values kept beside the records. Never personal data. */
export type OfflineMetaName =
  | "tenant-verification-round"
  | "discarded-pending-roll-call"
  | "storage-persistence";

export interface OfflineBlobStore {
  /** The device's one AES-GCM key, created on first use and never extractable by page code. */
  encryptionKey(): Promise<CryptoKey>;
  readRecord(tripId: string): Promise<SealedManifestRecord | undefined>;
  recordIds(): Promise<string[]>;
  /**
   * Writes the record. With `whenTenantRound`, only while the stored tenant
   * round still equals it, checked and written as one step; false when it did not.
   */
  writeRecord(
    record: SealedManifestRecord,
    options?: { whenTenantRound?: number },
  ): Promise<boolean>;
  /**
   * Deletes the record. With `when`, only if it holds for the record and the
   * tenant round read in the same step; `when` must be synchronous.
   */
  deleteRecord(
    tripId: string,
    options?: {
      when?: (record: SealedManifestRecord | undefined, tenantRound: unknown) => boolean;
    },
  ): Promise<boolean>;
  readMeta(name: OfflineMetaName): Promise<unknown>;
  /** `undefined` removes the value. */
  writeMeta(name: OfflineMetaName, value: unknown): Promise<void>;
  /**
   * Replaces the value with `next(previous)` as one step. `undefined` from
   * `next` leaves it untouched and resolves `undefined`.
   */
  updateMeta(name: OfflineMetaName, next: (previous: unknown) => unknown): Promise<unknown>;
}

/** Storage that cannot open now because an older tab still holds the previous version. */
export class OfflineStorageBlocked extends Error {
  constructor() {
    super("Offline storage upgrade is blocked by an older tab");
    this.name = "OfflineStorageBlocked";
  }
}
