/**
 * Keep this diver's trip-prep page on their phone (`src/worker/ready-page-cache.ts`), scoped to
 * `/ready/`, never `/`. Silent by design: any failure leaves the page as it was online.
 */
import { fieldOf, isRecord } from "@/lib/platform/unknown-value";

const READY_WORKER_SCOPE = "/ready/";

/** The Cache Storage cache that holds the one kept copy (`src/worker/ready-page-cache.ts`). */
export const READY_CACHE_NAME = "diveday-ready-page-v1";

/** Each readiness link's forget epoch, by path hash, so an earlier fetch cannot restore a cancelled copy. */
export const READY_FORGOTTEN_CACHE_NAME = "diveday-ready-forgotten-v1";

/** The offline snapshot's address, `/ready/<token>/offline` (`src/lib/ready-snapshot.ts`). */
export function readySnapshotPath(readyPath: string): string {
  return `${readyPath}/offline`;
}

/** What the server hands the worker: clock instants and three whole documents; no token, so the worker only chooses one. */
export type ReadySnapshot = {
  /** Server clock when the snapshot was built (epoch ms). */
  generatedAt: number;
  /** When the copy stops being served (epoch ms): `readyCopyKeepUntil`. */
  keepUntil: number;
  /** Served while the device clock agrees with the one it was saved on. */
  saved: string;
  /** Served with a warning when no clock history exists to check the device clock against. */
  unverified: string;
  /** Served instead of the copy when the device clock has gone backward. */
  rollback: string;
  /** A sentence above `saved`/`unverified` when a refresh failed. Text, never markup: the worker escapes it. */
  staleNotice: string;
};

/** The snapshot in `value`, or null when anything about its shape is off. */
export function parseReadySnapshot(value: unknown): ReadySnapshot | null {
  if (!isRecord(value)) return null;
  const { generatedAt, keepUntil, saved, unverified, rollback, staleNotice } = value;
  if (
    typeof generatedAt !== "number" ||
    !Number.isSafeInteger(generatedAt) ||
    generatedAt <= 0 ||
    typeof keepUntil !== "number" ||
    !Number.isSafeInteger(keepUntil) ||
    typeof saved !== "string" ||
    typeof unverified !== "string" ||
    typeof rollback !== "string" ||
    typeof staleNotice !== "string"
  ) {
    return null;
  }
  return {
    generatedAt,
    keepUntil,
    saved,
    unverified,
    rollback,
    staleNotice,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the phone's copy stops being served: a day after the boat is due back (or leaves). */
export function readyCopyKeepUntil(trip: { startsAt: Date; endsAt?: Date | null }): number {
  return (trip.endsAt ?? trip.startsAt).getTime() + DAY_MS;
}

const ACTIVATE_TIMEOUT_MS = 10_000;

/** How long a cancelled card waits for the worker to forget the page before dropping its own copy. */
export const FORGET_ANSWER_TIMEOUT_MS = 2_000;

function activeWorker(registration: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
  if (registration.active) return Promise.resolve(registration.active);
  const pending = registration.installing ?? registration.waiting;
  if (!pending) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ACTIVATE_TIMEOUT_MS);
    pending.addEventListener("statechange", () => {
      if (pending.state === "activated") {
        clearTimeout(timer);
        resolve(pending);
      } else if (pending.state === "redundant") {
        clearTimeout(timer);
        resolve(null);
      }
    });
  });
}

export async function keepReadyPageOnDevice(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
    const registration = await navigator.serviceWorker.register("/manifest-sw.js", {
      scope: READY_WORKER_SCOPE,
    });
    const worker = await activeWorker(registration);
    if (!worker) return false;
    return await new Promise<boolean>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        channel.port1.close();
        resolve(false);
      }, ACTIVATE_TIMEOUT_MS);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(fieldOf(event.data, "ok") === true);
      };
      worker.postMessage({ type: "KEEP_READY_PAGE" }, [channel.port2]);
    });
  } catch {
    return false;
  }
}

/** The cache key for a readiness copy: a SHA-256 of its path, so the key names no token. */
export function readyCopyKey(pathHash: string): string {
  return `/ready/kept/${pathHash}`;
}

/** The SHA-256, in hex, of a readiness page's path. */
export async function readyPathHash(path: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(path));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A cancelled seat takes its copy with it: the card the cancel lands on asks the controlling worker
 * to forget this page's copy, else deletes only its own path's entry. Answers whether it is gone; never throws.
 */
export async function forgetThisReadyPage(): Promise<boolean> {
  try {
    const serviceWorker = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
    // An uncontrolled page still reaches the registration; the worker answers by URL.
    let worker: ServiceWorker | null = serviceWorker?.controller ?? null;
    if (!worker) {
      try {
        worker = (await serviceWorker?.getRegistration(READY_WORKER_SCOPE))?.active ?? null;
      } catch {
        worker = null;
      }
    }
    const answer = worker ? await askWorkerToForget(worker) : null;
    if (answer === true) return true;
    // No confirmed forget: the page drops its own path's copy itself (idempotent).
    return await dropThisPagesReadyCopy();
  } catch {
    return false;
  }
}

/** The worker's answer, or null when it gave none in time. */
function askWorkerToForget(worker: ServiceWorker): Promise<boolean | null> {
  return new Promise<boolean | null>((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, FORGET_ANSWER_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(fieldOf(event.data, "ok") === true);
    };
    worker.postMessage({ type: "FORGET_READY_PAGE" }, [channel.port2]);
  });
}

/** Deletes this page's own kept copy, and no other link's. */
async function dropThisPagesReadyCopy(): Promise<boolean> {
  try {
    if (typeof caches === "undefined" || typeof location === "undefined") return false;
    const cache = await caches.open(READY_CACHE_NAME);
    await cache.delete(readyCopyKey(await readyPathHash(location.pathname)));
    return true;
  } catch {
    return false;
  }
}

/**
 * Take the kept copy off this browser ("Remove saved copy", every staff sign-out). Unregisters the
 * `/ready/` worker before deleting the cache so a save in flight cannot land after; the staff worker
 * at `/` stays. Gone until the link is next opened. Steps run independently; never throws.
 */
export async function forgetReadyPageCopy(): Promise<boolean> {
  const worker = typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
  let registrationsRemoved = true;
  if (worker) {
    try {
      const registrations = await worker.getRegistrations();
      const removed = await Promise.all(
        registrations
          .filter((registration) => new URL(registration.scope).pathname === READY_WORKER_SCOPE)
          .map((registration) => registration.unregister().catch(() => false)),
      );
      registrationsRemoved = removed.every(Boolean);
    } catch {
      registrationsRemoved = false;
    }
  }
  try {
    if (typeof caches === "undefined") return false;
    await caches.delete(READY_CACHE_NAME);
    // The forget markers too, so a shared device keeps no path hash.
    await caches.delete(READY_FORGOTTEN_CACHE_NAME);
    return registrationsRemoved;
  } catch {
    return false;
  }
}
