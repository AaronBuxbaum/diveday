"use client";
import {
  isOfflineManifestExpired,
  medicalAlertWordsOf,
  OFFLINE_MANIFEST_MAX_RETENTION_MS,
  OFFLINE_MANIFEST_RECORD_VERSION,
  type OfflineChecklistEvent,
  type OfflineManifestEnvelope,
  type OfflineManifestPayload,
  type OfflineManifestUpcomingResponse,
  type OfflineMedicalAlertsSavedBy,
  type OfflineRollCallEvent,
  offlineManifestExpiresAt,
  offlineSnapshotTokenClaims,
  pendingOfflineEventCount,
  withMedicalAlertWords,
} from "@/lib/boarding/offline-manifests";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { OfflineStorageBlocked, offlineBlobStore, type SealedManifestRecord } from "./blob-store";
import { announceManifestChange, type OfflineManifestChangeReason } from "./changes";
import { askToKeepOfflineCopiesOnce } from "./storage-persistence";

const blobs = () => offlineBlobStore();

/**
 * The hard ceiling on the pending-event exception below: how long past a
 * record's own `expiresAt` it may be kept readable *because* it still holds an
 * unsynced roll-call event. Past this it is deleted regardless of what is
 * queued on it, and the loss is written to the discard notice this module
 * keeps (see {@link readDiscardedOfflineRecords}) instead of vanishing.
 *
 * Why, at length: `docs/engineering/code-notes/features-boarding-offline.md`, "OFFLINE_MANIFEST_PENDING_GRACE_MS".
 */
export const OFFLINE_MANIFEST_PENDING_GRACE_MS = 2 * OFFLINE_MANIFEST_MAX_RETENTION_MS;

/**
 * What this device gave up when the ceiling above fired: enough for a human to
 * go and find out what was lost, and deliberately nothing more. No diver names,
 * no booking ids, no emergency contacts, no readiness text — the notice must not
 * quietly re-retain the very roster the discard exists to remove. A trip title
 * and the shop's own name are what make the loss actionable ("Reef Runners ·
 * Morning Two-Tank"); both are already on every staff-facing screen and neither
 * describes a person.
 */
export type DiscardedOfflineRecord = {
  /** Stable identity keeps a later loss on the same trip from being acknowledged accidentally. */
  noticeId: string;
  tripId: string;
  tripTitle: string;
  shopName: string;
  /** Saved tenant identity lets verified devices hide another shop's notice. */
  shopSlug: string;
  /** How many roll-call events on that record had never reached the server. */
  pendingEvents: number;
  discardedAt: string;
};

/** Newest kept; a device that somehow discards more than this has bigger news. */
const DISCARD_NOTICE_LIMIT = 50;

export type OfflineSyncResult = {
  clientEventId: string;
  status: "applied" | "duplicate" | "rejected";
  storedOccurredAt?: string;
  reason?: string;
  noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
};

/** The sync route's answer: one result per event, and each departure's snapshot revision. */
export type OfflineSyncResponse = {
  results: OfflineSyncResult[];
  refreshedManifests?: OfflineManifestUpcomingResponse;
  /** Absent when its read failed; see `offlineEventInCopy`. */
  snapshotRevisions?: Record<string, number>;
};

/**
 * A code, not a sentence (`src/lib` returns codes, not English — ADR
 * 20260731-domain-layer-copy-leaks) — this module is `"use client"` but still
 * framework-free domain logic, and its callers (`OfflineManifestView`,
 * `OfflineManifestManager`) display these to a captain mid-roll-call, so a
 * bare `Error("...")` string here would be the literal on-screen refusal text
 * for the fail-closed boarding gate, unlocalized. Callers map the code through their own
 * translator.
 */
export type OfflineManifestErrorCode =
  | "unavailable"
  | "expired"
  | "not_allowed"
  | "shop_changed"
  | "sync_paused"
  | "sign_in_required"
  | "sync_unreachable";

export class OfflineManifestError extends Error {
  readonly code: OfflineManifestErrorCode;
  constructor(code: OfflineManifestErrorCode) {
    super(`offline-manifest-error:${code}`);
    this.name = "OfflineManifestError";
    this.code = code;
  }
}

/**
 * What a refreshed snapshot says about the notes this device holds.
 * `unverified`: the old copy's token never proved its epoch, so none of its
 * text can be trusted to have crossed no erasure. `erasure`: a newer epoch,
 * so somebody in the shop was erased since, and only that person's own notes
 * go; every other note stays for the server, which judges each
 * one against its own signed token (`src/db/boarding/manifests/`).
 */
function refreshForSnapshot(
  previousToken: string | undefined,
  currentToken: string | undefined,
): "unverified" | "erasure" | undefined {
  const current = offlineSnapshotTokenClaims(currentToken);
  if (!current) return undefined;
  const previous = offlineSnapshotTokenClaims(previousToken);
  if (!previous) return "unverified";
  return current.epoch > previous.epoch ? "erasure" : undefined;
}

function clearSavedNotes<T extends OfflineRollCallEvent | OfflineChecklistEvent>(
  events: T[],
  disposition: NonNullable<OfflineSyncResult["noteDisposition"]>,
  clears: (event: T) => boolean = () => true,
): T[] {
  return events.map((event) =>
    event.note?.trim() && clears(event)
      ? { ...event, note: null, noteDisposition: disposition }
      : event,
  );
}

/**
 * `ANONYMIZED_PERSON_NAME` (`src/features/records/anonymization.ts`), which this client
 * module cannot import: that file pulls in `node:crypto`. A test pins the two.
 */
export const OFFLINE_ERASED_NAME = "[anonymized]";

/**
 * The roll-call subjects a fresh snapshot shows as erased: a seat or crew row
 * under the erased name. A subject the fresh copy no longer carries at all
 * may be erased too, but may as well have been moved or cancelled, so that
 * alone clears only a note the server already has (`applied`): a pending
 * "last seen at the mooring line" is never dropped on a guess.
 */
function erasedSubjectNote(payload: OfflineManifestPayload, tripId: string) {
  const manifest = payload.manifests.find((entry) => entry.trip.id === tripId);
  const named = new Map<string, string>();
  for (const diver of manifest?.divers ?? []) named.set(diver.bookingId, diver.fullName);
  for (const crew of manifest?.crew ?? []) if (crew.id) named.set(crew.id, crew.fullName);
  return (event: OfflineRollCallEvent) => {
    const subject = event.bookingId ?? event.crewPersonId;
    const name = subject ? named.get(subject) : undefined;
    if (name === OFFLINE_ERASED_NAME) return true;
    return name === undefined && event.syncStatus === "applied";
  };
}

function additionalData(version: number, tripId: string): ArrayBuffer {
  return new TextEncoder().encode(`${version}:${tripId}`).buffer as ArrayBuffer;
}

type CopyQueues = Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents"> & {
  snapshot: Pick<OfflineManifestPayload, "shop" | "manifests" | "erasureEpochToken">;
};

function carriedQueues(
  queues: CopyQueues | null,
  payload: OfflineManifestPayload,
  tripId: string,
): Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents"> {
  if (!queues) return { events: [], checklistEvents: [], arrivalEvents: [] };
  const refresh = refreshForSnapshot(queues.snapshot.erasureEpochToken, payload.erasureEpochToken);
  return {
    // A newer epoch clears only the erased person's own roll-call notes; a
    // checklist note is nobody's own data and stays.
    events:
      refresh === "unverified"
        ? clearSavedNotes(queues.events, "discarded_unverified_snapshot")
        : refresh === "erasure"
          ? clearSavedNotes(
              queues.events,
              "discarded_erasure_cutoff",
              erasedSubjectNote(payload, tripId),
            )
          : queues.events,
    checklistEvents:
      refresh === "unverified"
        ? clearSavedNotes(queues.checklistEvents, "discarded_unverified_snapshot")
        : queues.checklistEvents,
    arrivalEvents: queues.arrivalEvents,
  };
}

type SavedCopyForRefresh = {
  existing: OfflineManifestEnvelope | null;
  queues: CopyQueues | null;
  lostPendingEvents: number;
};

function nextTenantRound(previous: unknown): number | undefined {
  if (previous === undefined) return 1;
  if (
    typeof previous !== "number" ||
    !Number.isSafeInteger(previous) ||
    previous < 0 ||
    previous >= Number.MAX_SAFE_INTEGER
  ) {
    return undefined;
  }
  return previous + 1;
}

export async function persistEnvelope(
  envelope: OfflineManifestEnvelope,
  tenantRound?: number,
  changeReason: OfflineManifestChangeReason = "unknown",
): Promise<boolean> {
  const tripId = envelope.snapshot.manifests[0]?.trip.id;
  if (!tripId) throw new Error("Manifest snapshot has no trip");
  const key = await blobs().encryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12)).buffer as ArrayBuffer;
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: additionalData(OFFLINE_MANIFEST_RECORD_VERSION, tripId),
    },
    key,
    new TextEncoder().encode(JSON.stringify(envelope)).buffer as ArrayBuffer,
  );
  const persisted = await blobs().writeRecord(
    {
      tripId,
      version: OFFLINE_MANIFEST_RECORD_VERSION,
      expiresAt: envelope.snapshot.expiresAt,
      shopSlug: envelope.snapshot.shop.slug,
      pendingEvents: pendingOfflineEventCount(envelope),
      iv,
      ciphertext,
    },
    { whenTenantRound: tenantRound },
  );
  if (persisted) announceManifestChange(tripId, changeReason);
  return persisted;
}

/**
 * Allocate a monotonic, device-local ordering token before starting an
 * authenticated tenant lookup. It carries no tenant identity or authorization;
 * it only prevents an older response (including one returned to another tab or
 * the service worker) from acting after a newer request has begun.
 */
export async function beginOfflineTenantVerificationRound(): Promise<number> {
  const allocated = await blobs().updateMeta("tenant-verification-round", nextTenantRound);
  if (typeof allocated !== "number") throw new Error("Offline tenant round was not allocated");
  return allocated;
}

/**
 * Serializes a read-modify-write cycle against this trip's record across
 * tabs/windows (the live manifest's automatic save, the offline viewer's
 * roll-call append, and sync reconciliation can all be open at once). A plain
 * storage transaction doesn't cover this: each of those operations reads
 * the current record, decides what to write, and writes it back in *separate*
 * transactions, so one can read stale data, do its work, and overwrite what
 * another wrote in between — silently discarding a roll-call event the other
 * tab just recorded. Never called reentrantly (nothing under a lock calls back
 * into it for the same tripId), so this can't deadlock against itself.
 */
export function withManifestLock<T>(tripId: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request(`diveday-offline-manifest:${tripId}`, fn);
}

/**
 * Serializes the read-modify-write on the discard notice, which several trips'
 * reads can hit at once (`listOfflineManifests` loads every record in parallel,
 * and each one can discard). Its own lock name, never taken while holding it —
 * `withManifestLock` → this, never the reverse — so the pair cannot deadlock.
 */
function withNoticeLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request("diveday-offline-manifest-discards", fn);
}

async function readNotices(): Promise<DiscardedOfflineRecord[]> {
  const stored = await blobs().readMeta("discarded-pending-roll-call");
  return Array.isArray(stored) ? (stored as DiscardedOfflineRecord[]) : [];
}

/**
 * Appends the loss so a screen can report it later. **Never a throw path**: the
 * caller is mid-delete on a record that must go regardless (see
 * {@link OFFLINE_MANIFEST_PENDING_GRACE_MS}), and failing here would either
 * abort a retention deletion to preserve a footnote about it, or — worse —
 * delete the record and then propagate an error to a caller that treats it as
 * "storage is broken". Losing the notice is bad; keeping a foreign shop's
 * roster because the notice could not be written is the finding.
 */
async function noteDiscardedRecord(
  envelope: { snapshot: Pick<OfflineManifestPayload, "shop" | "manifests"> },
  pendingEvents: number,
): Promise<void> {
  const trip = envelope.snapshot.manifests[0]?.trip;
  try {
    await withNoticeLock(async () => {
      const existing = await readNotices();
      const next = [
        ...existing,
        {
          noticeId: crypto.randomUUID(),
          tripId: trip?.id ?? "",
          tripTitle: trip?.title ?? "",
          shopName: envelope.snapshot.shop.name,
          shopSlug: envelope.snapshot.shop.slug,
          pendingEvents,
          discardedAt: nowDate().toISOString(),
        } satisfies DiscardedOfflineRecord,
      ].slice(-DISCARD_NOTICE_LIMIT);
      await blobs().writeMeta("discarded-pending-roll-call", next);
    });
  } catch (error) {
    // Deliberately not rethrown — see the docblock above: the deletion must
    // win over its own footnote. But leave a trace, or a device that can
    // never write the notice looks identical to one with nothing to say.
    log("offline_manifest.discard_notice_failed", "error", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return;
  }
}

/**
 * Every unsynced roll-call record this device has thrown away at the retention
 * ceiling and not had acknowledged yet — the offline shell reads this and says
 * so on screen.
 *
 * It is durable rather than a return value from the delete, because the delete
 * frequently happens where there is no screen at all: the service worker's push
 * refresh, or `OfflineManifestAutoSave` inside the staff shop layout, both with
 * the shell closed. A returned value would be dropped by exactly the callers
 * whose loss nobody would otherwise hear about (that is the same shape as the
 * bug commit 194ee22 fixed in the worker — "no screen to say so"). Written once
 * and kept until a human acknowledges it: it carries no personal data, so
 * holding it costs nothing, and a notice that cleared itself on display would be
 * missed by the tablet nobody opened that day.
 */
export function readDiscardedOfflineRecords(): Promise<DiscardedOfflineRecord[]> {
  return readNotices();
}

/** Clears the notice above, once a human has actually seen it. */
export async function acknowledgeDiscardedOfflineRecords(
  acknowledged: Array<Pick<DiscardedOfflineRecord, "noticeId">>,
): Promise<void> {
  await withNoticeLock(async () => {
    const acknowledgedIds = new Set(acknowledged.map(({ noticeId }) => noticeId));
    const remaining = (await readNotices()).filter(
      (notice) => !acknowledgedIds.has(notice.noticeId),
    );
    await blobs().writeMeta(
      "discarded-pending-roll-call",
      remaining.length === 0 ? undefined : remaining,
    );
  });
}

/**
 * True once a record is far enough past its own `expiresAt` that the
 * pending-event exception stops applying — see
 * {@link OFFLINE_MANIFEST_PENDING_GRACE_MS} for the window and why it is bounded
 * at all. Reads the *stored* (plaintext) expiry, the same field
 * `isOfflineManifestExpired` is given here, so the two answers can never be
 * computed from different copies of the same date.
 */
function isPastPendingGrace(
  record: Pick<SealedManifestRecord, "expiresAt">,
  now: Date = nowDate(),
): boolean {
  return new Date(record.expiresAt).getTime() + OFFLINE_MANIFEST_PENDING_GRACE_MS <= now.getTime();
}

export async function loadOfflineManifest(tripId: string): Promise<OfflineManifestEnvelope | null> {
  const record = await blobs().readRecord(tripId);
  if (!record) return null;
  const key = await blobs().encryptionKey();
  let envelope: OfflineManifestEnvelope;
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: record.iv,
        additionalData: additionalData(OFFLINE_MANIFEST_RECORD_VERSION, tripId),
      },
      key,
      record.ciphertext,
    );
    envelope = JSON.parse(new TextDecoder().decode(plaintext)) as OfflineManifestEnvelope;
  } catch (error) {
    // Nothing recoverable from ciphertext this key can't open — if it's
    // also past its retention window, clean it up now rather than leaving
    // unreadable bytes behind forever with no delete button to clear them.
    if (isOfflineManifestExpired(record)) await discardUnreadableRecord(tripId, record, key);
    throw error;
  }
  if (isOfflineManifestExpired(record)) {
    // A record still holding a roll-call event that never reached the
    // server is the only copy of that evidence — keep serving it (as
    // stale) rather than silently discarding it, until every event is
    // resolved and it can expire for real on the next read.
    //
    // **Until the ceiling.** An event can only reconcile under the shop
    // that recorded it, so without an end a record whose shop never signs
    // into this device again would be kept — decryptable, listed, and
    // openable with no session on a shell that has no auth gate. Past
    // OFFLINE_MANIFEST_PENDING_GRACE_MS the record goes regardless of what
    // is queued on it, and the loss is written down (readDiscardedOfflineRecords)
    // rather than dropped in silence, because unsynced evidence of who came
    // back from a dive is not something to delete quietly.
    //
    // The rule lives here, in the one function that decrypts a record and
    // decides whether it still exists, so `listOfflineManifests` and
    // `purgeOfflineManifestsExceptShop` inherit it instead of re-deriving
    // it — the same chokepoint discipline the purge's own slug guard
    // follows. It is enforced lazily, on read: storage has no background
    // expiry, so the guarantee is "no read after the ceiling ever returns
    // it", exactly as the ordinary retention window has always worked.
    const pendingEvents = pendingOfflineEventCount(envelope);
    if (pendingEvents === 0 || isPastPendingGrace(record)) {
      if (pendingEvents > 0) await noteDiscardedRecord(envelope, pendingEvents);
      await deleteOfflineManifest(tripId);
      return null;
    }
  }
  return envelope;
}

async function openOtherVersionRecord(
  tripId: string,
  record: SealedManifestRecord,
  key: CryptoKey,
): Promise<CopyQueues | null> {
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: record.iv, additionalData: additionalData(record.version, tripId) },
      key,
      record.ciphertext,
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as CopyQueues;
  } catch {
    return null;
  }
}

async function discardUnreadableRecord(
  tripId: string,
  record: SealedManifestRecord,
  key: CryptoKey,
): Promise<void> {
  const other = await openOtherVersionRecord(tripId, record, key);
  if (other) {
    const pendingEvents = pendingOfflineEventCount(other);
    if (pendingEvents > 0) await noteDiscardedRecord(other, pendingEvents);
  }
  await deleteOfflineManifest(tripId);
}

async function savedCopyForRefresh(tripId: string): Promise<SavedCopyForRefresh> {
  const existing = await loadOfflineManifest(tripId).catch((error: unknown) => {
    if (error instanceof OfflineStorageBlocked) throw error;
    return null;
  });
  if (existing) return { existing, queues: existing, lostPendingEvents: 0 };
  const record = await blobs().readRecord(tripId);
  if (!record) return { existing: null, queues: null, lostPendingEvents: 0 };
  const queues = await openOtherVersionRecord(tripId, record, await blobs().encryptionKey());
  if (queues) return { existing: null, queues, lostPendingEvents: 0 };
  return { existing: null, queues: null, lostPendingEvents: record.pendingEvents };
}

/**
 * Every saved trip on this device, for the offline shell's list view (see
 * ADR 20260726-shopwide-offline-manifest-priming). Reuses loadOfflineManifest
 * per trip rather than a bespoke bulk-decrypt path so the same expiry/
 * pending-event rules (keep an expired record alive only while it still
 * holds an unsynced roll-call event, and only until
 * OFFLINE_MANIFEST_PENDING_GRACE_MS past its expiry) apply exactly once, in
 * one place, instead of being re-implemented here and risking drift. That is
 * also what makes simply *opening the shell* enough to clear a record past the
 * ceiling — no session, no network, no purge pass required.
 *
 * Ordered upcoming-or-active trips first (soonest departure on top — "the
 * next boat leaving"), then past trips still within their post-trip
 * retention window behind them: a plain ascending sort by start time alone
 * would put an old, already-departed trip ahead of tomorrow's departure
 * once the board has run for more than a few days, which is the opposite of
 * what this list is for.
 */
export async function listOfflineManifests(): Promise<OfflineManifestEnvelope[]> {
  const tripIds = await blobs().recordIds();
  const envelopes = await Promise.all(
    tripIds.map((tripId) => loadOfflineManifest(tripId).catch(() => null)),
  );
  const now = nowDate();
  const byStartsAt = (a: OfflineManifestEnvelope, b: OfflineManifestEnvelope) =>
    (a.snapshot.manifests[0]?.trip.startsAt ?? "").localeCompare(
      b.snapshot.manifests[0]?.trip.startsAt ?? "",
    );
  const saved = envelopes.filter(
    (envelope): envelope is OfflineManifestEnvelope => envelope !== null,
  );
  const isPast = (envelope: OfflineManifestEnvelope) => {
    const endsAt = envelope.snapshot.manifests[0]?.trip.endsAt;
    return !!endsAt && new Date(endsAt) < now;
  };
  return [
    ...saved.filter((envelope) => !isPast(envelope)).sort(byStartsAt),
    ...saved.filter(isPast).sort(byStartsAt),
  ];
}

/**
 * Deletes every device record belonging to a shop other than the one the
 * caller is currently signed into. This store has never been
 * shop-scoped — it's keyed purely by tripId, per browser origin, not per
 * shop — so a device shared across shops (a freelance captain, a resold or
 * reassigned boat tablet) could otherwise accumulate another shop's roster
 * indefinitely. Call this with the server-verified shop slug from
 * GET /api/offline-manifests/upcoming or GET /api/offline-manifests/identity
 * (never a client-supplied value, and never one read off a snapshot this
 * device already holds) any time either endpoint is reached, so the moment a
 * different shop's staff authenticates on this device, the previous shop's
 * cached manifests stop being readable — see ADR
 * 20260726-shopwide-offline-manifest-priming.
 *
 * Why, at length: `docs/engineering/code-notes/features-boarding-offline.md`, "purgeOfflineManifestsExceptShop".
 */
export async function purgeOfflineManifestsExceptShop(
  currentShopSlug: string,
  tenantRound: number,
  options: { isCurrent?: () => boolean } = {},
): Promise<string[]> {
  // **The guard is here, at the chokepoint, and not at the call sites.**
  //
  // This is the most destructive function in the feature: it deletes every
  // record whose shop does not match, so `""`, `undefined` or `null` makes
  // *every* record a mismatch and wipes the device — the current shop's copies
  // included, on a boat, with no page open to say so. A caller-side check only
  // ever protects the callers that remember to write one, and the two that
  // exist already disagreed about it: `OfflineManifestView` validated the slug
  // was a non-empty string, while `OfflineManifestAutoSave` reached this
  // through `(await response.json()) as OfflineManifestUpcomingResponse` — a
  // cast, not a parse, which happily yields `undefined` for `body.shop.slug`
  // and does not throw on the way past. Put the
  // refusal in the one function every path must go through and every present
  // and future caller — a new surface, the service worker, a test — inherits
  // it, with no version of "forgot to guard" that still reaches the delete
  // loop below.
  //
  // The parameter stays typed `string`, so a caller that *knows* it may be
  // holding `undefined` is still a `pnpm typecheck` failure rather than a
  // silent no-op; this is the runtime half, for the values a cast lets past
  // the compiler.
  if (
    typeof currentShopSlug !== "string" ||
    currentShopSlug.length === 0 ||
    !Number.isSafeInteger(tenantRound) ||
    tenantRound < 1
  )
    return [];
  const isCurrent = options.isCurrent;
  if (isCurrent && !isCurrent()) return [];
  const saved = await listOfflineManifests();
  if (isCurrent && !isCurrent()) return [];
  const candidates = saved.filter((envelope) => envelope.snapshot.shop.slug !== currentShopSlug);
  const deletedTripIds = await Promise.all(
    candidates.map((envelope) => {
      const tripId = envelope.snapshot.manifests[0]?.trip.id;
      if (!tripId) return Promise.resolve(null);
      return withManifestLock(tripId, async () => {
        // A later verification round may have started while this candidate
        // waited for the trip lock. Do not let an older tenant answer delete
        // records after the browser has established a newer tenant.
        if (isCurrent && !isCurrent()) return null;
        const current = await loadOfflineManifest(tripId);
        if (!current) return null;
        // Re-evaluate ownership from the locked record, not the pre-lock list.
        if (current.snapshot.shop.slug === currentShopSlug) return null;
        if (pendingOfflineEventCount(current) > 0) return null;
        // loadOfflineManifest can yield to storage; the verification round
        // may have changed while it was reading. Keep the final guard adjacent
        // to deletion, inside the same per-trip lock.
        if (isCurrent && !isCurrent()) return null;
        const deleted = await deletePurgeCandidate(tripId, currentShopSlug, tenantRound, isCurrent);
        if (!deleted) return null;
        return tripId;
      });
    }),
  );
  // Report only records this locked pass actually removed; selected-trip UI
  // uses that proof to distinguish a purge from a bookmark never saved here.
  return deletedTripIds.filter((tripId): tripId is string => tripId !== null);
}

/**
 * Atomically compare the shared verification round and plaintext safety
 * metadata with the delete. A different context can start a newer tenant
 * request between any preceding await and this step; the blob store checks and
 * deletes as one step. Missing metadata is treated as unknown and retained,
 * never guessed to be safe to delete.
 */
async function deletePurgeCandidate(
  tripId: string,
  currentShopSlug: string,
  tenantRound: number,
  isCurrent?: () => boolean,
): Promise<boolean> {
  if (isCurrent && !isCurrent()) return false;
  const deleted = await blobs().deleteRecord(tripId, {
    when: (record, latestRound) =>
      (!isCurrent || isCurrent()) &&
      latestRound === tenantRound &&
      typeof record?.shopSlug === "string" &&
      record.shopSlug.length > 0 &&
      record.shopSlug !== currentShopSlug &&
      record.pendingEvents === 0,
  });
  if (deleted) announceManifestChange(tripId, "delete");
  return deleted;
}

export async function saveOfflineManifest(
  payload: OfflineManifestPayload,
  options: {
    /**
     * False when the server says this viewer may no longer hold the words
     * (`offlineManifestMayHoldMedicalAlertWords`): the refresh drops them and who saved them.
     */
    keepMedicalAlertWords?: boolean;
    /** Shared tenant-verification round allocated before the payload request. */
    tenantRound?: number;
  } = {},
): Promise<OfflineManifestEnvelope> {
  const keepMedicalAlertWords = options.keepMedicalAlertWords ?? true;
  const trip = payload.manifests[0]?.trip;
  if (!trip || payload.manifests.length === 0) throw new Error("Manifest payload is empty");
  return withManifestLock(trip.id, async () => {
    // A copy this version cannot read never aborts the save, which would brick
    // the device's offline copy; its unsynced queues carry over when they open
    // under the copy's own version, and are written to the discard notice when not.
    const { existing, queues, lostPendingEvents } = await savedCopyForRefresh(trip.id);
    const savedAt = nowDate();
    // Snapshot tokens carry a server-authenticated epoch. This local comparison
    // only removes retained text from this device; every sync writer still
    // verifies the token MAC and compares the epoch server-side before accepting
    // note text. A changed snapshot id at the same epoch is an ordinary refresh
    // and must not erase notes staff added after the last deletion.
    const previousClaims = offlineSnapshotTokenClaims(existing?.snapshot.erasureEpochToken);
    const currentClaims = offlineSnapshotTokenClaims(payload.erasureEpochToken);
    if (
      existing &&
      previousClaims &&
      (!currentClaims ||
        currentClaims.epoch < previousClaims.epoch ||
        (currentClaims.epoch === previousClaims.epoch &&
          currentClaims.revision <= previousClaims.revision))
    ) {
      // An older in-flight render must not replace a post-erasure copy and put
      // erased names back on this device, or mark old facts fresh. A revoked
      // medical-alert grant still takes effect when the roster payload is stale.
      if (keepMedicalAlertWords) return existing;
      const { medicalAlertsSavedBy: _previous, ...withoutSavedBy } = existing;
      const revoked: OfflineManifestEnvelope = {
        ...withoutSavedBy,
        snapshot: {
          ...existing.snapshot,
          manifests: withMedicalAlertWords(existing.snapshot.manifests, {}),
        },
      };
      const persisted = await persistEnvelope(revoked, options.tenantRound, "snapshot");
      if (!persisted && options.tenantRound !== undefined)
        throw new OfflineManifestError("shop_changed");
      return revoked;
    }
    // **The medical alerts' words** (H-20261023-medical-alert-for-the amendment). A payload from the
    // server never carries them, and any it did carry are dropped here. Words
    // an explicit save already put on this copy stay through the background
    // refreshes that follow, for every diver the fresh board still flags, so
    // the divemaster's tap at the dock survives the five-minute refresh,
    // unless the server says this viewer may no longer hold them
    // (`keepMedicalAlertWords`). Signing out or another person signing in
    // removes them too (`wipeOfflineMedicalAlerts`).
    const kept =
      keepMedicalAlertWords && existing?.medicalAlertsSavedBy
        ? medicalAlertWordsOf(existing.snapshot.manifests)
        : {};
    const manifests = withMedicalAlertWords(payload.manifests, kept);
    const carriesWords = Object.keys(medicalAlertWordsOf(manifests)).length > 0;
    const envelope: OfflineManifestEnvelope = {
      ...(existing?.selectedRollCallMeetingDay !== undefined
        ? { selectedRollCallMeetingDay: existing.selectedRollCallMeetingDay }
        : {}),
      snapshot: {
        ...payload,
        manifests,
        version: OFFLINE_MANIFEST_RECORD_VERSION,
        snapshotId: payload.snapshotId ?? crypto.randomUUID(),
        savedAt: savedAt.toISOString(),
        expiresAt: offlineManifestExpiresAt(savedAt, new Date(trip.endsAt)).toISOString(),
      },
      ...carriedQueues(queues, payload, trip.id),
      ...(carriesWords && existing?.medicalAlertsSavedBy
        ? { medicalAlertsSavedBy: existing.medicalAlertsSavedBy }
        : {}),
    };
    const persisted = await persistEnvelope(envelope, options.tenantRound, "snapshot");
    if (!persisted && options.tenantRound !== undefined)
      throw new OfflineManifestError("shop_changed");
    if (persisted && lostPendingEvents > 0) {
      await noteDiscardedRecord({ snapshot: payload }, lostPendingEvents);
    }
    void askToKeepOfflineCopiesOnce(); // a prompt never holds up the save
    return envelope;
  });
}

/**
 * **Puts the medical alerts' words on this device's copy of one departure**
 * (H-20261023-medical-alert-for-the amendment), after a permitted reader tapped save-for-offline and
 * `POST /api/offline-manifests/[tripId]/medical-alerts` recorded the save on
 * each diver's trail. Only divers the copy already flags take words, and the
 * copy records who saved them. Null when there is no copy to put them on.
 */
export async function saveOfflineMedicalAlerts(
  tripId: string,
  texts: Readonly<Record<string, string>>,
  savedBy: OfflineMedicalAlertsSavedBy,
  tenantRound?: number,
): Promise<OfflineManifestEnvelope | null> {
  return withManifestLock(tripId, async () => {
    const existing = await loadOfflineManifest(tripId).catch(() => null);
    if (!existing) return null;
    const manifests = withMedicalAlertWords(existing.snapshot.manifests, texts);
    const carriesWords = Object.keys(medicalAlertWordsOf(manifests)).length > 0;
    const { medicalAlertsSavedBy: _previous, ...rest } = existing;
    const envelope: OfflineManifestEnvelope = {
      ...rest,
      snapshot: { ...existing.snapshot, manifests },
      ...(carriesWords ? { medicalAlertsSavedBy: savedBy } : {}),
    };
    const persisted = await persistEnvelope(envelope, tenantRound, "medical-alerts");
    if (!persisted && tenantRound !== undefined) throw new OfflineManifestError("shop_changed");
    return envelope;
  });
}

/**
 * **Takes the medical alerts' words off every copy on this device** (H-20261023-medical-alert-for-the
 * amendment), keeping the rest of each copy: the roster, the fact of each
 * alert, and every queued roll-call event. Run on sign-out with no argument,
 * and with `keepSavedBy` whenever the server names who is signed in now
 * (`/api/offline-manifests/upcoming`), so a shared tablet never shows one
 * person's saved words to the next.
 */
export async function wipeOfflineMedicalAlerts(
  keepSavedBy?: string,
  tenantRound?: number,
): Promise<void> {
  const saved = await listOfflineManifests();
  await Promise.all(
    saved
      .filter(
        (envelope) =>
          envelope.medicalAlertsSavedBy &&
          (!keepSavedBy || envelope.medicalAlertsSavedBy.personId !== keepSavedBy),
      )
      .map((envelope) => {
        const tripId = envelope.snapshot.manifests[0]?.trip.id;
        if (!tripId) return Promise.resolve();
        return withManifestLock(tripId, async () => {
          const current = await loadOfflineManifest(tripId).catch(() => null);
          if (!current?.medicalAlertsSavedBy) return;
          if (keepSavedBy && current.medicalAlertsSavedBy.personId === keepSavedBy) return;
          const { medicalAlertsSavedBy: _wiped, ...rest } = current;
          await persistEnvelope(
            {
              ...rest,
              snapshot: {
                ...current.snapshot,
                manifests: withMedicalAlertWords(current.snapshot.manifests, {}),
              },
            },
            tenantRound,
            "medical-alerts",
          );
        });
      }),
  );
}

async function deleteOfflineManifest(tripId: string): Promise<void> {
  await blobs().deleteRecord(tripId);
  announceManifestChange(tripId, "delete");
}
