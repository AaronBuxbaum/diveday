import path from "node:path";
import type { Page } from "@playwright/test";
import { OFFLINE_MANIFEST_PENDING_GRACE_MS } from "../src/features/boarding/offline";
import {
  OFFLINE_MANIFEST_AGING_MS,
  OFFLINE_MANIFEST_RECORD_VERSION,
} from "../src/lib/boarding/offline-manifests";
import { offlineCopySaved } from "./deck-helpers";
import { expect } from "./fixtures";
import type { SavedEnvelope } from "./saved-envelope";
import { E2E_FROZEN_CLOCK } from "./servers";
import { openTripTab } from "./trip-page-helpers";
import { staffCopy } from "./visual-harness";
import { openReefTrip } from "./visual-scenes";

/**
 * Wait until the offline service worker is *activated* before navigating into a shell surface: a
 * navigation that starts against an active worker is controlled from its first byte, so
 * `OfflineShellVersionBanner`'s `controllerchange` never fires mid-capture. Activated, not "this page
 * is controlled": a page whose navigation was in flight at activation is never claimed. Only for
 * captures that reach the shell through a primed manifest page.
 */
export async function settleOfflineShellWorker(page: Page) {
  const workerState = () =>
    page.evaluate(async () => {
      const registration = await navigator.serviceWorker?.getRegistration("/");
      if (!registration) return "no registration";
      const { installing, waiting, active } = registration;
      if (active?.state === "activated") return "activated";
      return `installing ${installing?.state ?? "none"} · waiting ${waiting?.state ?? "none"} · active ${active?.state ?? "none"}`;
    });
  try {
    await expect.poll(workerState).toBe("activated");
  } catch (error) {
    const served = await Promise.all(
      ["/manifest-sw.js", "/offline-manifest"].map(async (path) => {
        const response = await page.request.get(new URL(path, page.url()).toString());
        return `GET ${path} ${response.status()}`;
      }),
    );
    throw new Error(
      `the offline shell's worker never activated: its registration reads "${await workerState()}" (${served.join(", ")})`,
      { cause: error },
    );
  }
}

/** The IndexedDB names `src/features/boarding/offline/` writes under. */
const OFFLINE_DB = "diveday-offline-manifests";
const OFFLINE_KEY_STORE = "keys";
const OFFLINE_MANIFEST_STORE = "manifests";
const OFFLINE_KEY_ID = "manifest-aes-gcm-v1";

/** An `expiresAt` past the pending-event reprieve, derived from the constant so the seed follows it. */
export const PAST_PENDING_GRACE = new Date(
  Date.parse(E2E_FROZEN_CLOCK) - OFFLINE_MANIFEST_PENDING_GRACE_MS - 24 * 60 * 60 * 1000,
).toISOString();

/** A `savedAt` in the "aging" tier against the frozen clock, derived from the product's constant. */
export const AGING_SAVED_AT = new Date(
  Date.parse(E2E_FROZEN_CLOCK) - OFFLINE_MANIFEST_AGING_MS / 2,
).toISOString();

/** A shop that is not the seeded one, for the cross-shop purge. */
export const OTHER_SHOP = { slug: "reef-runners", name: "Reef Runners" };

/**
 * Rewrite one saved offline record in place, through the store's own AES key, for states the app
 * cannot produce on a fresh fixture (weeks past retention with unsent roll call; another shop's copy).
 * Decrypts and re-encrypts a real record, so everything not named stays what the product wrote.
 * **Call it from `/offline-manifest`, never a `/shop/**` page**: the staff shell's auto-save can
 * overwrite the record.
 */
export async function rewriteSavedOfflineRecord(
  page: Page,
  tripId: string,
  change: {
    shop?: { slug: string; name: string };
    expiresAt?: string;
    /** When this device last took a copy; the app always writes "just now". */
    savedAt?: string;
    /** Roll-call events to queue as never-sent, one per diver on the roster. */
    pendingRollCalls?: number;
    /** Mark queued observations as awaiting staff review. */
    reviewRollCalls?: boolean;
  },
) {
  await page.evaluate(
    async ({ tripId, change, recordVersion, names }) => {
      const openDatabase = () =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(names.db);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("could not open the store"));
        });
      const read = <T>(db: IDBDatabase, store: string, key: string) =>
        new Promise<T | undefined>((resolve, reject) => {
          const request = db.transaction(store, "readonly").objectStore(store).get(key);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error ?? new Error("could not read the store"));
        });

      const db = await openDatabase();
      try {
        const key = await read<CryptoKey>(db, names.keyStore, names.keyId);
        const record = await read<{ iv: ArrayBuffer; ciphertext: ArrayBuffer }>(
          db,
          names.manifestStore,
          tripId,
        );
        if (!key || !record) throw new Error(`no offline record saved for trip ${tripId}`);
        const additionalData = new TextEncoder().encode(`${recordVersion}:${tripId}`);
        const plaintext = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: record.iv, additionalData },
          key,
          record.ciphertext,
        );
        const envelope: SavedEnvelope = JSON.parse(new TextDecoder().decode(plaintext));
        if (!envelope.snapshot?.shop || !Array.isArray(envelope.events)) {
          throw new Error("the saved record is not a roll call copy");
        }

        if (change.shop) envelope.snapshot.shop = { ...envelope.snapshot.shop, ...change.shop };
        if (change.expiresAt) envelope.snapshot.expiresAt = change.expiresAt;
        // Before the event loop below stamps each queued roll call with the snapshot's `savedAt`.
        if (change.savedAt) envelope.snapshot.savedAt = change.savedAt;
        for (let index = 0; index < (change.pendingRollCalls ?? 0); index += 1) {
          const bookingId = envelope.snapshot.manifests[0]?.divers[index]?.bookingId;
          if (!bookingId) throw new Error("the saved roster has too few divers to record against");
          envelope.events.push({
            // Fixed: it rides in the encrypted payload, and a per-run value is a per-run ciphertext.
            clientEventId: `visual-${tripId}-${index}`,
            snapshotId: envelope.snapshot.snapshotId,
            snapshotSavedAt: envelope.snapshot.savedAt,
            tripId,
            bookingId,
            checkpoint: "departure",
            status: "not_boarded",
            note: null,
            occurredAt: envelope.snapshot.savedAt,
            syncStatus: "pending",
            ...(change.reviewRollCalls
              ? { reviewRequired: true, rejectionReason: "booking_unavailable" }
              : {}),
          });
        }

        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData },
          key,
          new TextEncoder().encode(JSON.stringify(envelope)),
        );
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(names.manifestStore, "readwrite");
          // `expiresAt` is also stored in the clear and read by the retention check, so both copies move.
          transaction.objectStore(names.manifestStore).put({
            tripId,
            expiresAt: envelope.snapshot.expiresAt,
            iv: iv.buffer,
            ciphertext,
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () =>
            reject(transaction.error ?? new Error("could not write the store"));
          transaction.onabort = () =>
            reject(transaction.error ?? new Error("the store write was aborted"));
        });
      } finally {
        db.close();
      }
    },
    {
      tripId,
      change,
      recordVersion: OFFLINE_MANIFEST_RECORD_VERSION,
      names: {
        db: OFFLINE_DB,
        keyStore: OFFLINE_KEY_STORE,
        manifestStore: OFFLINE_MANIFEST_STORE,
        keyId: OFFLINE_KEY_ID,
      },
    },
  );
}

/**
 * The offline shell's tenant lookup. Refusing it holds the cross-shop purge still: a refused request
 * reads as no signal, and the purge declines to guess a shop.
 */
export const IDENTITY_ROUTE = "**/api/offline-manifests/identity*";

/**
 * Open the reef charter's manifest, wait for its device copy, and leave the page on the offline shell
 * with the tenant lookup refused, ready for `rewriteSavedOfflineRecord`. Refused before the shell
 * opens: its mount starts a purge that would delete a record rewritten to another shop.
 */
export async function savedOfflineRecordFor(page: Page): Promise<string> {
  await openReefTrip(page);
  await openTripTab(page, "Manifest");
  await offlineCopySaved(page);
  // Priming just registered a worker: settle it so the version banner cannot land in the capture.
  await settleOfflineShellWorker(page);
  const tripId = new URL(page.url()).pathname.match(/\/trips\/([^/?]+)/)?.[1];
  if (!tripId) throw new Error(`could not read a trip id from ${page.url()}`);
  await page.route(IDENTITY_ROUTE, (route) => route.abort());
  await page.goto("/offline-manifest");
  // The with-trips heading proves the store was read and the rows are on screen.
  await page.getByRole("heading", { name: staffCopy("manifest.deck.savedCopy") }).waitFor();
  return tripId;
}
