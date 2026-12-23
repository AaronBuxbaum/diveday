"use client";
import { offlineSnapshotTokenClaims } from "@/lib/boarding/offline-manifest-events";
import { isOfflineManifestPayload } from "@/lib/boarding/offline-manifest-shapes";
import {
  isOfflineManifestExpired,
  OFFLINE_MANIFEST_MAX_RETENTION_MS,
  OFFLINE_MANIFEST_RECORD_VERSION,
  type OfflineChecklistEvent,
  type OfflineManifestEnvelope,
  type OfflineManifestPayload,
  type OfflineMedicalAlertsSavedBy,
  type OfflineRollCallEvent,
  offlineManifestExpiresAt,
  pendingOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import {
  medicalAlertWordsOf,
  type OfflineMedicalAlertWords,
  withMedicalAlertWords,
} from "@/lib/boarding/offline-medical-alerts";
import { log } from "@/lib/platform/log";
import { fieldOf, isRecord } from "@/lib/platform/unknown-value";
import { nowDate } from "@/lib/time/clock";
import { OfflineStorageBlocked, offlineBlobStore, type SealedManifestRecord } from "./blob-store";
import { announceManifestChange, type OfflineManifestChangeReason } from "./changes";
import { askToKeepOfflineCopiesOnce } from "./storage-persistence";

const blobs = () => offlineBlobStore();

/**
 * How long past `expiresAt` a record with an unsynced roll-call event stays readable; past this it is
 * deleted regardless and the loss written to the discard notice. Why at length:
 * `docs/engineering/code-notes/features-boarding-offline.md`, "OFFLINE_MANIFEST_PENDING_GRACE_MS".
 */
export const OFFLINE_MANIFEST_PENDING_GRACE_MS = 2 * OFFLINE_MANIFEST_MAX_RETENTION_MS;

/**
 * Enough for a human to find out what was lost and nothing more: no diver names, booking ids or
 * contacts, so the notice never re-retains the discarded roster.
 */
export type DiscardedOfflineRecord = {
  noticeId: string;
  tripId: string;
  tripTitle: string;
  shopName: string;
  shopSlug: string;
  pendingEvents: number;
  discardedAt: string;
};

const DISCARD_NOTICE_LIMIT = 50;

export const NOTE_DISPOSITIONS = [
  "discarded_erasure_cutoff",
  "discarded_unverified_snapshot",
] as const;

export type OfflineSyncResult = {
  clientEventId: string;
  status: "applied" | "duplicate" | "rejected" | "unrecognized";
  storedOccurredAt?: string;
  reason?: string;
  noteDisposition?: (typeof NOTE_DISPOSITIONS)[number];
};

export type OfflineSyncResponse = {
  results: OfflineSyncResult[];
  refreshedManifests: unknown;
  /** Absent when its read failed (`offlineEventInCopy`). */
  snapshotRevisions: unknown;
};

/** A code: callers translate it (ADR 20260731-domain-layer-copy-leaks). */
export type OfflineManifestErrorCode =
  | "unavailable"
  | "expired"
  | "not_allowed"
  | "shop_changed"
  | "round_superseded"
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
 * `unverified`: the old token never proved its epoch, so none of its text is trusted. `erasure`: a newer
 * epoch drops only the erased person's own notes; the server judges the rest.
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

/** `ANONYMIZED_PERSON_NAME`, which this client module cannot import (it pulls in `node:crypto`). A test pins the two. */
export const OFFLINE_ERASED_NAME = "[anonymized]";

/**
 * Subjects a fresh snapshot shows under the erased name. A subject simply missing may have moved, so it
 * clears only a note the server already applied.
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
  return new TextEncoder().encode(`${version}:${tripId}`).buffer;
}

type CopyQueues = Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents"> & {
  snapshot: Pick<OfflineManifestPayload, "shop" | "manifests" | "erasureEpochToken">;
};

function savedCopyIn(plaintext: ArrayBuffer): unknown {
  const saved: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  // mutation-ok: spreading null or a scalar still gives no snapshot, so the copy is refused either way
  return isRecord(saved) ? { checklistEvents: [], arrivalEvents: [], ...saved } : saved;
}

const COPY_QUEUES = ["events", "checklistEvents", "arrivalEvents"] as const;

function isCopyQueues(value: unknown): value is CopyQueues {
  return (
    isOfflineManifestPayload(fieldOf(value, "snapshot")) &&
    COPY_QUEUES.every((queue) => Array.isArray(fieldOf(value, queue)))
  );
}

function isSavedEnvelope(value: unknown): value is OfflineManifestEnvelope {
  return (
    isCopyQueues(value) &&
    typeof fieldOf(value.snapshot, "savedAt") === "string" &&
    typeof fieldOf(value.snapshot, "expiresAt") === "string"
  );
}

function carriedQueues(
  queues: CopyQueues | null,
  payload: OfflineManifestPayload,
  tripId: string,
): Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents"> {
  if (!queues) return { events: [], checklistEvents: [], arrivalEvents: [] };
  const refresh = refreshForSnapshot(queues.snapshot.erasureEpochToken, payload.erasureEpochToken);
  return {
    // A checklist note is nobody's own data and stays.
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
  const iv = crypto.getRandomValues(new Uint8Array(12)).buffer;
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: additionalData(OFFLINE_MANIFEST_RECORD_VERSION, tripId),
    },
    key,
    new TextEncoder().encode(JSON.stringify(envelope)).buffer,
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
 * A device-local ordering token, taken before a tenant lookup, so an older response never acts after a
 * newer request began. Carries no identity or authority.
 */
export async function beginOfflineTenantVerificationRound(): Promise<number> {
  const allocated = await blobs().updateMeta("tenant-verification-round", nextTenantRound);
  if (typeof allocated !== "number") throw new Error("Offline tenant round was not allocated");
  return allocated;
}

/**
 * Serializes read-modify-write on one trip's record across tabs: each operation reads and writes in
 * separate transactions and would otherwise drop another tab's roll-call event. Never reentrant.
 */
export function withManifestLock<T>(tripId: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request(`diveday-offline-manifest:${tripId}`, fn);
}

/** Its own lock, always taken after `withManifestLock`, never the reverse, so the pair cannot deadlock. */
function withNoticeLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  return navigator.locks.request("diveday-offline-manifest-discards", fn);
}

async function readNotices(): Promise<DiscardedOfflineRecord[]> {
  const stored = await blobs().readMeta("discarded-pending-roll-call");
  return Array.isArray(stored) ? stored.filter(isRecord).map(discardNotice) : [];
}

function discardNotice(stored: Record<string, unknown>): DiscardedOfflineRecord {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  return {
    noticeId: text(stored.noticeId),
    tripId: text(stored.tripId),
    tripTitle: text(stored.tripTitle),
    shopName: text(stored.shopName),
    shopSlug: text(stored.shopSlug),
    pendingEvents: typeof stored.pendingEvents === "number" ? stored.pendingEvents : 0,
    discardedAt: text(stored.discardedAt),
  };
}

/** Never throws: the caller is mid-delete on a record that must go regardless. */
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
    // Not rethrown: the deletion wins over its footnote. Logged so a broken notice is visible.
    log("offline_manifest.discard_notice_failed", "error", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return;
  }
}

/**
 * Every unsynced record thrown away at the ceiling and not yet acknowledged. Durable, because the delete
 * usually happens with no screen open (the worker, the auto-save). Kept until a human acknowledges it;
 * it holds no personal data.
 */
export function readDiscardedOfflineRecords(): Promise<DiscardedOfflineRecord[]> {
  return readNotices();
}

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
 * Past the grace ceiling. Reads the stored expiry, the field `isOfflineManifestExpired` reads, so both
 * answers come from one date.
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
    const saved = savedCopyIn(plaintext);
    if (!isSavedEnvelope(saved)) throw new Error("The saved copy is not a manifest");
    envelope = saved;
  } catch (error) {
    // Unreadable and expired: clean it up rather than leave bytes nobody can delete.
    if (isOfflineManifestExpired(record)) await discardUnreadableRecord(tripId, record, key);
    throw error;
  }
  if (isOfflineManifestExpired(record)) {
    // A record holding an unsynced event is the only copy of that evidence: keep serving it as stale, until
    // the ceiling, past which it goes and the loss is written down. Enforced lazily on read, in the one
    // function that decrypts a record, so every reader inherits it.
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
    const saved = savedCopyIn(plaintext);
    return isCopyQueues(saved) ? saved : null;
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
 * Every saved trip, through `loadOfflineManifest` so the expiry rules apply once. Upcoming or active trips
 * first (soonest on top), then past ones.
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
 * Deletes every device record of a shop other than the signed-in one (the store is keyed by trip only).
 * Pass the server-verified slug, never a client or snapshot value
 * (ADR 20260726-shopwide-offline-manifest-priming). Why at length:
 * `docs/engineering/code-notes/features-boarding-offline.md`, "purgeOfflineManifestsExceptShop".
 */
export async function purgeOfflineManifestsExceptShop(
  currentShopSlug: string,
  tenantRound: number,
  options: { isCurrent?: () => boolean } = {},
): Promise<string[]> {
  // The guard is here, at the chokepoint: an empty or missing slug would make every record a mismatch and
  // wipe the device. A cast at a call site can let `undefined` past the compiler.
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
        // A newer verification round may have started while this waited for the lock.
        if (isCurrent && !isCurrent()) return null;
        const current = await loadOfflineManifest(tripId);
        if (!current) return null;
        if (current.snapshot.shop.slug === currentShopSlug) return null;
        if (pendingOfflineEventCount(current) > 0) return null;
        // The final guard stays adjacent to deletion, inside the same lock.
        if (isCurrent && !isCurrent()) return null;
        const deleted = await deletePurgeCandidate(tripId, currentShopSlug, tenantRound, isCurrent);
        if (!deleted) return null;
        return tripId;
      });
    }),
  );
  // Only records this pass removed: the UI uses it to tell a purge from a trip never saved.
  return deletedTripIds.filter((tripId): tripId is string => tripId !== null);
}

/**
 * The blob store compares the verification round and safety metadata with the delete as one step.
 * Missing metadata is retained, never guessed safe.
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
    /** False when the server says this viewer may no longer hold the words. */
    keepMedicalAlertWords?: boolean;
    tenantRound?: number;
  } = {},
): Promise<OfflineManifestEnvelope> {
  const keepMedicalAlertWords = options.keepMedicalAlertWords ?? true;
  const trip = payload.manifests[0]?.trip;
  if (!trip || payload.manifests.length === 0) throw new Error("Manifest payload is empty");
  return withManifestLock(trip.id, async () => {
    // An unreadable copy never aborts the save; its queues carry over or go to the discard notice.
    const { existing, queues, lostPendingEvents } = await savedCopyForRefresh(trip.id);
    const savedAt = nowDate();
    // Local disposal only; every sync writer verifies the token and epoch server-side. A new snapshot id at
    // the same epoch is an ordinary refresh and keeps notes.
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
      // An older render must not replace a post-erasure copy; a revoked medical grant still applies.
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
        throw new OfflineManifestError("round_superseded");
      return revoked;
    }
    // Medical alert words (H-20261023-medical-alert-for-the) never come in a server payload: a recorded
    // save's words outlive a refresh while the diver is flagged and `keepMedicalAlertWords` holds.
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
      throw new OfflineManifestError("round_superseded");
    if (persisted && lostPendingEvents > 0) {
      await noteDiscardedRecord({ snapshot: payload }, lostPendingEvents);
    }
    void askToKeepOfflineCopiesOnce(); // a prompt never holds up the save
    return envelope;
  });
}

/**
 * Puts medical alert words on one departure's copy after the server recorded the save
 * (H-20261023-medical-alert-for-the). Only divers the copy flags; null with no copy.
 */
export async function saveOfflineMedicalAlerts(
  tripId: string,
  words: Readonly<Record<string, OfflineMedicalAlertWords>>,
  savedBy: OfflineMedicalAlertsSavedBy,
  tenantRound?: number,
): Promise<OfflineManifestEnvelope | null> {
  return withManifestLock(tripId, async () => {
    const existing = await loadOfflineManifest(tripId).catch(() => null);
    if (!existing) return null;
    const own =
      existing.medicalAlertsSavedBy?.personId === savedBy.personId
        ? medicalAlertWordsOf(existing.snapshot.manifests)
        : {};
    const manifests = withMedicalAlertWords(existing.snapshot.manifests, { ...own, ...words });
    const carriesWords = Object.keys(medicalAlertWordsOf(manifests)).length > 0;
    const { medicalAlertsSavedBy: _previous, ...rest } = existing;
    const envelope: OfflineManifestEnvelope = {
      ...rest,
      snapshot: { ...existing.snapshot, manifests },
      ...(carriesWords ? { medicalAlertsSavedBy: savedBy } : {}),
    };
    const persisted = await persistEnvelope(envelope, tenantRound, "medical-alerts");
    if (!persisted && tenantRound !== undefined) throw new OfflineManifestError("round_superseded");
    return envelope;
  });
}

/**
 * Takes medical alert words off every copy, keeping the rest, so a shared tablet never shows one
 * person's saved words to the next (H-20261023-medical-alert-for-the).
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
