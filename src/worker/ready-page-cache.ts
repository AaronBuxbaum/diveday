/**
 * **The diver's trip-prep copies, kept on their own phone**: what each
 * `/ready/<token>` this browser opened could say, served only when the network
 * fails or stops answering.
 *
 * At a marina with no signal the diver had the printed pass or nothing. This
 * keeps one copy per readiness link (a parent with two children, a diver with
 * two bookings), at most {@link READY_COPY_LIMIT}, of a purpose-built snapshot,
 * under rules chosen so a copy can never be a way in that the
 * link itself was not:
 *
 * - **A snapshot, not the page.** The worker never stores the page it was
 *   handed. It asks the server for `/ready/<token>/offline` (the route
 *   `src/app/(token)/ready/[token]/offline/route.ts`), which reads a short list of
 *   fields off the verified booking and answers three finished documents.
 *   They hold no token, no link and no form, so there is nothing to redact
 *   here. The served document carries a Content-Security-Policy that allows
 *   no script and no network.
 * - **Only from a registration scoped to `/ready/`** (the caller checks): the
 *   staff worker at `/` never stores one.
 * - **Only the page itself, same origin, by its exact path**: the token in the
 *   path *is* the capability, so the cache answers only someone who already
 *   holds it. No query string, nothing under it (`/forms`), no redirect.
 * - **Keys that name no token** (security review of layer 8, D1): Cache
 *   Storage is origin-wide and any same-origin script can list its keys, so
 *   each copy lives at `readyCopyKey(<SHA-256 of its path>)`.
 * - **The diver can remove them**: "Remove saved copy" on the page, and every
 *   staff sign-out, run `forgetReadyPageCopy` (`src/lib/boarding/ready-offline.ts`).
 * - **Expiry follows a trusted server time**: the snapshot carries the server's
 *   clock when it was built, which calibrates the device clock offset used to
 *   estimate expiry. A backward jump, or no clock history to compare with,
 *   serves a warning document instead.
 * - **Bounded by the trip, not only by the clock** (D2): the snapshot names the
 *   instant its copy expires, capped at {@link READY_COPY_MAX_AGE_MS}. A server
 *   that refuses one (a cancelled booking, a departure called off, a dead
 *   link) clears that path's copy, and a cancelled landing forgets it
 *   outright. A save whose request began before that forget stores
 *   nothing: each path has a request marker in
 *   {@link READY_FORGOTTEN_CACHE_NAME} naming its newest request and its
 *   forget epoch.
 *
 * **A residual we accept**: a staff cancel
 * or a blow-out reaches a copy only when the diver next opens the link online;
 * the copy's own date is the bound.
 */

import {
  parseReadySnapshot,
  READY_CACHE_NAME,
  READY_FORGOTTEN_CACHE_NAME,
  type ReadySnapshot,
  readyCopyKey,
  readyPathHash,
  readySnapshotPath,
} from "@/lib/boarding/ready-offline";
import { looksLikeBookingLinkToken } from "@/lib/bookings/booking-link-shape";

/** A readiness link and nothing else: `/ready/` and one booking-link token. */
function isReadyPagePath(pathname: string): boolean {
  return (
    pathname.startsWith("/ready/") && looksLikeBookingLinkToken(pathname.slice("/ready/".length))
  );
}

/** Two weeks: the ceiling on any copy, whatever day the page names. */
export const READY_COPY_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** How many links one phone keeps; the oldest saved goes first. */
export const READY_COPY_LIMIT = 6;

const PATH_HASH_HEADER = "x-diveday-path-sha256";
const COPY_FORGOTTEN_VERSION_HEADER = "x-diveday-copy-forgotten-version";
const COPY_REQUEST_ID_HEADER = "x-diveday-copy-request-id";
const REQUEST_ID_HEADER = "x-diveday-ready-request-id";
const REQUEST_FORGOTTEN_VERSION_HEADER = "x-diveday-ready-request-forgotten-version";
const KEEP_UNTIL_HEADER = "x-diveday-keep-until";
const DEVICE_SAVED_AT_HEADER = "x-diveday-device-saved-at";
/** Set on a kept copy when the diver has since seen the page online and the copy could not be refreshed. */
const STALE_HEADER = "x-diveday-copy-stale";
const CLOCK_WATERMARK_HEADER = "x-diveday-clock-watermark";
const READY_CLOCK_CACHE_NAME = "diveday-ready-clock-v1";
const READY_CLOCK_KEY = "/ready/clock-observation";
const READY_CLOCK_STATE_HEADER = "x-diveday-ready-copy-time-state";

/** The request marker for one path, inside {@link READY_FORGOTTEN_CACHE_NAME}. */
function requestKey(pathHash: string): string {
  return `/ready/request/${pathHash}`;
}

function numericHeader(response: Response, name: string): number | null {
  const value = Number(response.headers.get(name));
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

type ReadyCache = Pick<Cache, "keys" | "match" | "put" | "delete">;
type ReadyCacheStorage = {
  open(cacheName: string): Promise<ReadyCache>;
  delete(cacheName: string): Promise<boolean>;
};

type ClockWatermark = { kind: "missing" | "corrupt" } | { kind: "valid"; at: number };

let readyClockOrder: Promise<unknown> = Promise.resolve();

function serializeClockObservation<T>(operation: () => Promise<T>): Promise<T> {
  const next = readyClockOrder.then(operation, operation);
  readyClockOrder = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function readClockWatermark(storage: ReadyCacheStorage): Promise<ClockWatermark> {
  try {
    const cache = await storage.open(READY_CLOCK_CACHE_NAME);
    const marker = await cache.match(READY_CLOCK_KEY);
    if (!marker) return { kind: "missing" };
    const at = numericHeader(marker, CLOCK_WATERMARK_HEADER);
    return at === null ? { kind: "corrupt" } : { kind: "valid", at };
  } catch {
    return { kind: "corrupt" };
  }
}

/** Persist the highest readiness-worker wall-clock reading across restarts. */
export async function observeReadyPageClock(
  storage: ReadyCacheStorage,
  now: number,
): Promise<void> {
  if (!Number.isSafeInteger(now) || now <= 0) return;
  await serializeClockObservation(async () => {
    try {
      const cache = await storage.open(READY_CLOCK_CACHE_NAME);
      const marker = await cache.match(READY_CLOCK_KEY);
      if (marker) {
        const previous = numericHeader(marker, CLOCK_WATERMARK_HEADER);
        // An unreadable marker may conceal a higher observation; never lower it.
        if (previous === null || now <= previous) return;
      }
      await cache.put(
        READY_CLOCK_KEY,
        new Response(null, { headers: { [CLOCK_WATERMARK_HEADER]: String(now) } }),
      );
    } catch {
      // The fallback will keep the copy visibly unverified if storage is unavailable.
    }
  });
}

/**
 * The document the phone is shown. The policy allows inline style and nothing
 * else: no script, no request, no frame, no form.
 */
function documentHeaders(state: "known" | "unverified" | "rollback"): Headers {
  return new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    [READY_CLOCK_STATE_HEADER]: state,
  });
}

const pathHash = readyPathHash;

/** The cache key for a request this module may handle, or null for every other. */
export function readyPagePath(url: URL, origin: string): string | null {
  if (url.origin !== origin) return null;
  return isReadyPagePath(url.pathname) ? url.pathname : null;
}

/** Whether this registration is the diver's `/ready/` one rather than the staff worker. */
export function isReadyScope(scope: string | undefined): boolean {
  if (!scope) return false;
  try {
    return new URL(scope).pathname === "/ready/";
  } catch {
    return false;
  }
}

function storable(response: Response): boolean {
  if (!response.ok || response.redirected) return false;
  // "basic" is a same-origin response; anything opaque or CORS never lands here.
  if (response.type !== "basic" && response.type !== "default") return false;
  return (response.headers.get("content-type") ?? "").includes("text/html");
}

export type ReadyPageRequest = {
  pathHash: string;
  forgottenVersion: string;
  requestId: string;
  /** Network requests remain useful when storage is unavailable; they just cannot publish. */
  durable: boolean;
};

// Requests this worker has seen forgotten, even when the durable marker write
// failed; and the newest request per path, so a forget can name it before
// any await.
const locallyInvalidated = new Set<string>();
const localLatestRequest = new Map<string, string>();

// Order request starts and forget markers separately from cache publication,
// so a new fetch can start while an older response is being written.
let readyOrder: Promise<unknown> = Promise.resolve();
function serializeReadyOrder<T>(operation: () => Promise<T>): Promise<T> {
  const next = readyOrder.then(operation, operation);
  readyOrder = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
let readyPublication: Promise<unknown> = Promise.resolve();
function serializeReadyPublication<T>(operation: () => Promise<T>): Promise<T> {
  const next = readyPublication.then(operation, operation);
  readyPublication = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function readMarker(storage: ReadyCacheStorage, hash: string): Promise<Response | undefined> {
  const markers = await storage.open(READY_FORGOTTEN_CACHE_NAME);
  return markers.match(requestKey(hash));
}

export function beginReadyPageRequest(
  storage: ReadyCacheStorage,
  path: string,
): Promise<ReadyPageRequest> {
  return serializeReadyOrder(async () => {
    const hash = await pathHash(path);
    const request: ReadyPageRequest = {
      pathHash: hash,
      forgottenVersion: "",
      requestId: crypto.randomUUID(),
      durable: false,
    };
    try {
      const markers = await storage.open(READY_FORGOTTEN_CACHE_NAME);
      const marker = await markers.match(requestKey(hash));
      request.forgottenVersion = marker?.headers.get(REQUEST_FORGOTTEN_VERSION_HEADER) ?? "";
      await markers.put(
        requestKey(hash),
        new Response(null, {
          headers: {
            [REQUEST_ID_HEADER]: request.requestId,
            [REQUEST_FORGOTTEN_VERSION_HEADER]: request.forgottenVersion,
          },
        }),
      );
      localLatestRequest.set(path, request.requestId);
      request.durable = true;
    } catch {
      // Storage failure must not block the live page. The response carries an
      // unpublishable request so it cannot overwrite or fall back to stale data.
      request.durable = false;
    }
    return request;
  });
}

/** Whether no forget has landed on this path since `request` began. */
async function forgottenVersionIsCurrent(
  storage: ReadyCacheStorage,
  hash: string,
  request: ReadyPageRequest,
): Promise<boolean> {
  if (request.pathHash !== hash || locallyInvalidated.has(request.requestId)) return false;
  const marker = await readMarker(storage, hash);
  return (marker?.headers.get(REQUEST_FORGOTTEN_VERSION_HEADER) ?? "") === request.forgottenVersion;
}

/** Whether `request` is still this path's newest and nothing forgot it since. */
async function requestIsCurrent(
  storage: ReadyCacheStorage,
  hash: string,
  request: ReadyPageRequest,
): Promise<boolean> {
  if (request.pathHash !== hash || locallyInvalidated.has(request.requestId)) return false;
  const marker = await readMarker(storage, hash);
  if (!marker) return false;
  return (
    marker.headers.get(REQUEST_ID_HEADER) === request.requestId &&
    marker.headers.get(REQUEST_FORGOTTEN_VERSION_HEADER) === request.forgottenVersion
  );
}

/** A snapshot that has not come in this long is not coming; the save gives up. */
const SNAPSHOT_TIMEOUT_MS = 10_000;

/**
 * The server's snapshot for `path`: the snapshot, `"gone"` when the server
 * says there is nothing to keep (a dead link, a cancelled seat, a departure
 * called off), or null when the answer could not be read: a timeout, a 5xx, a
 * 429 from the throttle. Null never clears a copy (only 404 does), though the
 * caller labels the held copy as older. Same origin, no redirect, never from
 * the HTTP cache.
 */
async function fetchSnapshot(path: string): Promise<ReadySnapshot | "gone" | null> {
  try {
    const reply = await fetch(readySnapshotPath(path), {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
    });
    if (reply.status === 404) return "gone";
    if (!reply.ok || reply.redirected) return null;
    // Same origin only: nothing opaque or cross-origin is a snapshot.
    if (reply.type !== "basic" && reply.type !== "default") return null;
    if (!(reply.headers.get("content-type") ?? "").includes("application/json")) return null;
    return parseReadySnapshot(await reply.json());
  } catch {
    return null;
  }
}

/**
 * Keep at most {@link READY_COPY_LIMIT} copies, the most recently saved, and
 * nothing in the cache that is not one. Request markers for paths with no copy
 * go too once there are more than twice that many: a missing marker only
 * stops an in-flight save from publishing, which is the safe side.
 */
async function pruneCopies(storage: ReadyCacheStorage, cache: ReadyCache): Promise<void> {
  const copies: Array<{ request: Request; savedAt: number }> = [];
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    const kept = path.startsWith(readyCopyKey("")) ? await cache.match(request) : undefined;
    const savedAt = kept ? numericHeader(kept, DEVICE_SAVED_AT_HEADER) : null;
    if (savedAt === null) {
      await cache.delete(request);
      continue;
    }
    copies.push({ request, savedAt });
  }
  copies.sort((a, b) => b.savedAt - a.savedAt);
  for (const { request } of copies.slice(READY_COPY_LIMIT)) await cache.delete(request);
  const keptHashes = new Set(
    copies
      .slice(0, READY_COPY_LIMIT)
      .map(({ request }) => new URL(request.url).pathname.slice(readyCopyKey("").length)),
  );
  const markers = await storage.open(READY_FORGOTTEN_CACHE_NAME);
  const markerKeys = await markers.keys();
  if (markerKeys.length <= READY_COPY_LIMIT * 2) return;
  for (const request of markerKeys) {
    const hash = new URL(request.url).pathname.slice(requestKey("").length);
    if (!keptHashes.has(hash)) await markers.delete(request);
  }
}

/**
 * Keep the server's snapshot for `path` as that link's copy, replacing the
 * one it had. `response` is the live page this save was triggered by: it only
 * has to be a real page of ours (`storable`); none of it is stored. Returns
 * whether a copy was kept; a server that refuses a snapshot, or one already
 * past its date, clears that path's copy.
 *
 * `request` records whether ordering was durably captured before the fetch.
 * A nondurable request may still process terminal truth, but cannot publish a
 * saved copy.
 */
export async function saveReadyPage({
  storage,
  path,
  response,
  now,
  request,
  mayPublish = () => true,
}: {
  storage: ReadyCacheStorage;
  path: string;
  response: Response;
  now: number;
  request?: ReadyPageRequest;
  mayPublish?: () => boolean;
}): Promise<boolean> {
  if (!storable(response)) return false;
  const hash = await pathHash(path);
  const order = request ?? (await beginReadyPageRequest(storage, path));
  if (order.pathHash !== hash) return false;
  const snapshot = await fetchSnapshot(path);
  if (snapshot === null) {
    // The diver has just been served the live page (`response`) and no newer
    // snapshot could be had: the held copy is now older than what they read.
    // Keep it, but say so; never serve it as if it were current.
    if (order.durable) await markCopyStale(storage, hash, order);
    return false;
  }
  if (snapshot === "gone" || snapshot.keepUntil <= snapshot.generatedAt) {
    await forgetReadyPage(storage, path, now);
    return false;
  }
  if (!order.durable || !Number.isSafeInteger(now)) return false;
  const cache = await storage.open(READY_CACHE_NAME);
  const key = readyCopyKey(hash);
  const headers = new Headers({
    "content-type": "application/json",
    [KEEP_UNTIL_HEADER]: String(
      Math.min(snapshot.keepUntil, snapshot.generatedAt + READY_COPY_MAX_AGE_MS),
    ),
    [DEVICE_SAVED_AT_HEADER]: String(now),
    [PATH_HASH_HEADER]: hash,
    [COPY_FORGOTTEN_VERSION_HEADER]: order.forgottenVersion,
    [COPY_REQUEST_ID_HEADER]: order.requestId,
  });
  await observeReadyPageClock(storage, now);
  if (!(await requestIsCurrent(storage, hash, order))) return false;
  const copy = new Response(JSON.stringify(snapshot), { headers });
  return serializeReadyPublication(async () => {
    if (!(await requestIsCurrent(storage, hash, order))) return false;
    if (!mayPublish()) return false;
    await cache.put(key, copy);
    // A forget can land between the pre-write check and Cache.put. Recheck
    // after the write and remove only this request's copy.
    if (!(await forgottenVersionIsCurrent(storage, hash, order))) {
      const kept = await cache.match(key);
      if (kept?.headers.get(COPY_REQUEST_ID_HEADER) === order.requestId) await cache.delete(key);
      return false;
    }
    await pruneCopies(storage, cache);
    return mayPublish();
  });
}

/** Label the copy kept for this path as older than what the diver last saw online. */
async function markCopyStale(
  storage: ReadyCacheStorage,
  hash: string,
  order: ReadyPageRequest,
): Promise<void> {
  try {
    const cache = await storage.open(READY_CACHE_NAME);
    const key = readyCopyKey(hash);
    await serializeReadyPublication(async () => {
      if (!(await requestIsCurrent(storage, hash, order))) return;
      const kept = await cache.match(key);
      if (!kept || kept.headers.has(STALE_HEADER)) return;
      const headers = new Headers(kept.headers);
      headers.set(STALE_HEADER, "1");
      await cache.put(key, new Response(await kept.text(), { headers }));
    });
  } catch {
    // Could not label it: the copy keeps its own dated banner.
  }
}

/** `html` with the stale notice as its first paragraph. The notice is plain text; it is escaped here. */
function withStaleNotice(html: string, text: string): string {
  const escaped = text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
  const notice = `<p><strong>${escaped}</strong></p>`;
  return html.includes("<body>") ? html.replace("<body>", `<body>${notice}`) : notice + html;
}

/** The kept copy for `path`, if there is one and it is still in date. */
export async function readyPageFallback(
  storage: ReadyCacheStorage,
  path: string,
  now: number,
): Promise<Response | undefined> {
  const cache = await storage.open(READY_CACHE_NAME);
  const hash = await pathHash(path);
  const key = readyCopyKey(hash);
  const cached = await cache.match(key);
  if (!cached) return undefined;
  // Whether this copy is still the diver's to see. A cancelled path's copy is
  // deleted; one whose cancellation state cannot be read is only withheld.
  const stillValid = async (): Promise<boolean> => {
    try {
      const marker = await readMarker(storage, hash);
      const forgotten =
        marker !== undefined &&
        marker.headers.get(REQUEST_FORGOTTEN_VERSION_HEADER) !==
          cached.headers.get(COPY_FORGOTTEN_VERSION_HEADER);
      if (!forgotten) return true;
      await cache.delete(key).catch(() => false);
    } catch {
      // Do not serve a possibly cancelled copy offline.
    }
    return false;
  };
  if (!(await stillValid())) return undefined;
  const snapshot = parseReadySnapshot(await cached.json().catch(() => null));
  const keepUntil = Number(cached.headers.get(KEEP_UNTIL_HEADER));
  const deviceSavedAt = numericHeader(cached, DEVICE_SAVED_AT_HEADER);
  // A copy this worker did not write, or one that lost a field, is not served.
  if (
    !snapshot ||
    deviceSavedAt === null ||
    !Number.isFinite(keepUntil) ||
    cached.headers.get(PATH_HASH_HEADER) !== hash
  ) {
    await cache.delete(key);
    return undefined;
  }
  const watermark = await readClockWatermark(storage);
  const rollback =
    Number.isSafeInteger(now) &&
    [deviceSavedAt, watermark.kind === "valid" ? watermark.at : null].some(
      (observedAt) => observedAt !== null && now < observedAt,
    );
  if (rollback) {
    return new Response(snapshot.rollback, { headers: documentHeaders("rollback") });
  }
  if (watermark.kind === "valid") await observeReadyPageClock(storage, now);
  // Rebase wall-clock elapsed time onto the trusted server generation instant.
  if (snapshot.generatedAt + (now - deviceSavedAt) > keepUntil) {
    await cache.delete(key);
    return undefined;
  }
  // Recheck after asynchronous body parsing: cancellation may persist its
  // marker while this fallback was preparing the response.
  if (!(await stillValid())) return undefined;
  const stale = cached.headers.has(STALE_HEADER);
  const body = (html: string) => (stale ? withStaleNotice(html, snapshot.staleNotice) : html);
  return watermark.kind === "valid"
    ? new Response(body(snapshot.saved), { headers: documentHeaders("known") })
    : new Response(body(snapshot.unverified), { headers: documentHeaders("unverified") });
}

/**
 * Drop `path`'s copy: its seat was cancelled, or the server said there is
 * nothing to keep. Writes a new forget epoch on the path's marker first, so a
 * save begun before it stores nothing; other links' copies stay. A
 * delete that cannot finish deletes every copy on the phone rather than leave
 * this one. Answers whether the forget was durable; never throws.
 */
export function forgetReadyPage(
  storage: ReadyCacheStorage,
  path: string,
  _now: number,
): Promise<boolean> {
  // Close the same-worker validation/write window at once, before any await.
  const latest = localLatestRequest.get(path);
  if (latest) locallyInvalidated.add(latest);
  const hashed = pathHash(path);
  const invalidated = hashed.then((hash) =>
    serializeReadyOrder(async () => {
      try {
        const markers = await storage.open(READY_FORGOTTEN_CACHE_NAME);
        // The newest request for this path may come from before a restart.
        const current = (await markers.match(requestKey(hash)))?.headers.get(REQUEST_ID_HEADER);
        if (current) locallyInvalidated.add(current);
        await markers.put(
          requestKey(hash),
          new Response(null, {
            headers: {
              [REQUEST_ID_HEADER]: crypto.randomUUID(),
              [REQUEST_FORGOTTEN_VERSION_HEADER]: crypto.randomUUID(),
            },
          }),
        );
        localLatestRequest.delete(path);
        return true;
      } catch {
        return false;
      }
    }),
  );
  return serializeReadyPublication(async () => {
    const durable = await invalidated.catch(() => false);
    try {
      const cache = await storage.open(READY_CACHE_NAME);
      await cache.delete(readyCopyKey(await hashed));
      await pruneCopies(storage, cache).catch(() => undefined);
      return durable;
    } catch {
      await storage.delete(READY_CACHE_NAME).catch(() => false);
      return false;
    }
  });
}
