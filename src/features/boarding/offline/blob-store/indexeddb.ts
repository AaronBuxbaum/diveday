"use client";
import {
  type OfflineBlobStore,
  type OfflineMetaName,
  OfflineStorageBlocked,
  type SealedManifestRecord,
} from "./port";

/**
 * The web adapter. Raising `DB_VERSION` drops everything a device saved under
 * an earlier one: a copy is re-saved from the server, never migrated.
 *
 * **That includes roll calls not yet sent.** Dropping the stores deletes every
 * queued tap with them, silently, and an unsent tap is the only record of who
 * a crew member saw come back aboard. Fine while no real device holds one;
 * once crews count with this, a bump needs an upgrade that keeps the
 * unsynced events (or refuses to run until they are sent).
 */
const DB_NAME = "diveday-offline-manifests";
const DB_VERSION = 3;
const META_STORE = "keys";
const RECORD_STORE = "manifests";
const KEY_ID = "manifest-aes-gcm-v1";
const META_KEYS: Record<OfflineMetaName, string> = {
  "tenant-verification-round": "tenant-verification-round-v1",
  "discarded-pending-roll-call": "discarded-pending-roll-call-v1",
  "storage-persistence": "storage-persistence-v1",
};

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  let blocked = false;
  request.onupgradeneeded = () => {
    if (blocked) {
      request.transaction?.abort();
      return;
    }
    const db = request.result;
    for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name);
    db.createObjectStore(META_STORE);
    db.createObjectStore(RECORD_STORE, { keyPath: "tripId" });
  };
  return new Promise((resolve, reject) => {
    request.onblocked = () => {
      blocked = true;
      reject(new OfflineStorageBlocked());
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => {
      if (!blocked) reject(request.error ?? new Error("IndexedDB request failed"));
    };
  });
}

/** Each call opens and closes its own connection, so a version change in another tab is never held up. */
async function withDatabase<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDatabase();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

/**
 * Serializes the read-or-generate-and-write of the key. Two first-ever
 * callers would otherwise each generate their own key, and only the last
 * write survives: every record sealed under the other could never be opened.
 */
function withKeyLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request("diveday-offline-manifest-key", fn);
}

async function readOrCreateKey(): Promise<CryptoKey> {
  return withDatabase(async (db) => {
    const read = db.transaction(META_STORE, "readonly");
    const existing = await requestResult(read.objectStore(META_STORE).get(KEY_ID));
    await transactionDone(read);
    if (existing instanceof CryptoKey) return existing;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const write = db.transaction(META_STORE, "readwrite");
    write.objectStore(META_STORE).put(key, KEY_ID);
    await transactionDone(write);
    return key;
  });
}

export function indexedDbBlobStore(): OfflineBlobStore {
  // Callers in this context share one read; the lock covers other tabs and the worker.
  let keyRequest: Promise<CryptoKey> | undefined;
  return {
    encryptionKey: () => {
      keyRequest ??= withKeyLock(readOrCreateKey).finally(() => {
        keyRequest = undefined;
      });
      return keyRequest;
    },

    readRecord: (tripId) =>
      withDatabase(async (db) => {
        const transaction = db.transaction(RECORD_STORE, "readonly");
        const record = (await requestResult(transaction.objectStore(RECORD_STORE).get(tripId))) as
          | SealedManifestRecord
          | undefined;
        await transactionDone(transaction);
        return record;
      }),

    recordIds: () =>
      withDatabase(async (db) => {
        const transaction = db.transaction(RECORD_STORE, "readonly");
        const ids = (await requestResult(
          transaction.objectStore(RECORD_STORE).getAllKeys(),
        )) as string[];
        await transactionDone(transaction);
        return ids;
      }),

    writeRecord: (record, options = {}) =>
      withDatabase(async (db) => {
        const transaction = db.transaction([META_STORE, RECORD_STORE], "readwrite");
        const done = transactionDone(transaction);
        let written = false;
        const write = () => {
          transaction.objectStore(RECORD_STORE).put(record);
          written = true;
        };
        const { whenTenantRound } = options;
        if (whenTenantRound === undefined) write();
        else
          transaction
            .objectStore(META_STORE)
            .get(META_KEYS["tenant-verification-round"]).onsuccess = (event) => {
            if ((event.target as IDBRequest<unknown>).result === whenTenantRound) write();
          };
        await done;
        return written;
      }),

    deleteRecord: (tripId, options = {}) =>
      withDatabase(async (db) => {
        const transaction = db.transaction([META_STORE, RECORD_STORE], "readwrite");
        const done = transactionDone(transaction);
        const records = transaction.objectStore(RECORD_STORE);
        const { when } = options;
        let deleted = false;
        if (!when) {
          records.delete(tripId);
          deleted = true;
        } else {
          // Both reads land in this one transaction, and the delete is queued
          // from whichever callback arrives second, so nothing can slip between.
          let round: { value: unknown } | undefined;
          let record: { value: SealedManifestRecord | undefined } | undefined;
          const decide = () => {
            if (!round || !record || !when(record.value, round.value)) return;
            records.delete(tripId);
            deleted = true;
          };
          transaction
            .objectStore(META_STORE)
            .get(META_KEYS["tenant-verification-round"]).onsuccess = (event) => {
            round = { value: (event.target as IDBRequest<unknown>).result };
            decide();
          };
          records.get(tripId).onsuccess = (event) => {
            record = {
              value: (event.target as IDBRequest<SealedManifestRecord | undefined>).result,
            };
            decide();
          };
        }
        await done;
        return deleted;
      }),

    readMeta: (name) =>
      withDatabase(async (db) => {
        const transaction = db.transaction(META_STORE, "readonly");
        const value = await requestResult(transaction.objectStore(META_STORE).get(META_KEYS[name]));
        await transactionDone(transaction);
        return value;
      }),

    writeMeta: (name, value) =>
      withDatabase(async (db) => {
        const transaction = db.transaction(META_STORE, "readwrite");
        const store = transaction.objectStore(META_STORE);
        if (value === undefined) store.delete(META_KEYS[name]);
        else store.put(value, META_KEYS[name]);
        await transactionDone(transaction);
      }),

    updateMeta: (name, next) =>
      withDatabase(async (db) => {
        const transaction = db.transaction(META_STORE, "readwrite");
        const done = transactionDone(transaction);
        const store = transaction.objectStore(META_STORE);
        let stored: unknown;
        store.get(META_KEYS[name]).onsuccess = (event) => {
          const value = next((event.target as IDBRequest<unknown>).result);
          if (value === undefined) return;
          store.put(value, META_KEYS[name]);
          stored = value;
        };
        await done;
        return stored;
      }),
  };
}
