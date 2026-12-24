"use client";
import {
  heldOfflineRollCallIds,
  offlineSnapshotTokenClaims,
} from "@/lib/boarding/offline-manifest-events";
import {
  offlineManifestMayHoldMedicalAlertWords,
  offlineManifestPayloads,
  offlineManifestShopSlug,
  offlineManifestViewerPersonId,
} from "@/lib/boarding/offline-manifest-identity";
import {
  canRecordOfflineArrival,
  canRecordOfflineChecklistCheck,
  canRecordOfflineCrewStatus,
  canRecordOfflineStatus,
  heldOfflineRollCallNotes,
  isOfflineManifestExpired,
  type OfflineArrivalEvent,
  type OfflineChecklistEvent,
  type OfflineManifestEnvelope,
  type OfflineRollCallEvent,
  offlineNetworkWorkCount,
  offlineRollCallSubject,
  sendableOfflineRollCallEvents,
} from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { isOneOf } from "@/lib/platform/is-one-of";
import { fieldOf } from "@/lib/platform/unknown-value";
import { nowDate } from "@/lib/time/clock";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  NOTE_DISPOSITIONS,
  OfflineManifestError,
  type OfflineSyncResponse,
  type OfflineSyncResult,
  persistEnvelope,
  saveOfflineManifest,
  wipeOfflineMedicalAlerts,
  withManifestLock,
} from "./storage";

/**
 * Queue one roll-call result for a diver or crew member, the subject read once through
 * `offlineRollCallSubject`. An input naming neither or both is refused: an unattributable event survives,
 * syncs, and makes a claim. A `cleared` names the exact statement it withdraws; only the server validates it.
 */
export async function appendOfflineRollCall(
  tripId: string,
  input: Pick<
    OfflineRollCallEvent,
    | "bookingId"
    | "crewPersonId"
    | "checkpoint"
    | "status"
    | "retractsClientEventId"
    | "note"
    | "observedEvidenceIds"
    | "reconcilesEvidence"
    | "meetingDay"
    | "physicalPresenceOnly"
  > &
    Partial<
      Pick<
        OfflineRollCallEvent,
        "snapshotId" | "snapshotSavedAt" | "erasureEpochToken" | "occurredAt" | "clientEventId"
      >
    >,
): Promise<OfflineManifestEnvelope> {
  const capturedAt = nowDate().toISOString();
  const occurredAt = input.occurredAt ?? capturedAt;
  // A delayed entry is an audit instant, never causal observation.
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(occurredAt) ||
    !Number.isFinite(Date.parse(occurredAt)) ||
    new Date(occurredAt).toISOString().slice(0, 19) !== occurredAt.slice(0, 19) ||
    Date.parse(occurredAt) > Date.parse(capturedAt)
  ) {
    throw new OfflineManifestError("not_allowed");
  }
  const eventIdentity = input.clientEventId ?? crypto.randomUUID(); // mutation-ok: a replayed tap keeps its id, and the button never sends an empty one
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope) throw new OfflineManifestError("unavailable");
    // An expired copy kept only for unsynced evidence records no new roll call (H-20260724-product-now-uses-explicit).
    if (isOfflineManifestExpired(envelope.snapshot)) {
      throw new OfflineManifestError("expired");
    }
    const subject = offlineRollCallSubject(input);
    if (!subject) throw new OfflineManifestError("not_allowed");
    if (
      input.meetingDay !== undefined &&
      (!Number.isInteger(input.meetingDay) ||
        input.meetingDay < 0 ||
        input.meetingDay >= (envelope.snapshot.rollCallMeetingDays?.length ?? 1))
    ) {
      throw new OfflineManifestError("not_allowed");
    }
    if (subject.kind === "crew" && input.physicalPresenceOnly) {
      throw new OfflineManifestError("not_allowed");
    }
    const allowed =
      subject.kind === "crew"
        ? canRecordOfflineCrewStatus(
            envelope.snapshot,
            subject.crewPersonId,
            input.status,
            input.checkpoint,
          )
        : canRecordOfflineStatus(
            envelope.snapshot,
            subject.bookingId,
            input.status,
            input.checkpoint,
            input.physicalPresenceOnly,
          );
    if (!allowed) {
      throw new OfflineManifestError("not_allowed");
    }
    const witnessKey =
      subject.kind === "crew"
        ? `crew:${subject.crewPersonId}:${input.checkpoint}`
        : `seat:${subject.bookingId}:${input.checkpoint}`;
    const witness =
      !input.snapshotId || input.snapshotId === envelope.snapshot.snapshotId
        ? envelope.snapshot.rollCallWitnesses?.[witnessKey]
        : undefined;
    envelope.events.push({
      ...input,
      ...(witness
        ? {
            rollCallWitness: witness,
            meetingDay: input.meetingDay ?? envelope.snapshot.rollCallMeetingDay ?? 0,
          }
        : {}),
      clientEventId: eventIdentity,
      snapshotId: input.snapshotId ?? envelope.snapshot.snapshotId,
      snapshotSavedAt: input.snapshotSavedAt ?? envelope.snapshot.savedAt,
      erasureEpochToken: input.snapshotId
        ? input.erasureEpochToken
        : envelope.snapshot.erasureEpochToken,
      tripId,
      occurredAt,
      syncStatus: "pending",
    });
    await persistEnvelope(envelope, undefined, "record");
    return envelope;
  });
}

/** A refused tap leaves the queue (ADR 20261222-one-local-first-deck). */
export async function settleOfflineRollCall(
  tripId: string,
  clientEventId: string,
  answer: { ok: true; storedOccurredAt?: string; snapshotRevision?: number } | { ok: false },
): Promise<void> {
  await withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    const queued = envelope?.events.find((event) => event.clientEventId === clientEventId);
    if (!envelope || queued?.syncStatus !== "pending") return;
    envelope.events = answer.ok
      ? envelope.events.map((event) =>
          event === queued
            ? {
                ...event,
                syncStatus: "applied",
                storedOccurredAt: answer.storedOccurredAt,
                syncedAtRevision: answer.snapshotRevision,
              }
            : event,
        )
      : envelope.events.filter((event) => event !== queued);
    await persistEnvelope(envelope, undefined, "record");
  });
}

/** `appendOfflineRollCall`'s sibling for one checklist item. */
export async function appendOfflineChecklistCheck(
  tripId: string,
  input: Pick<
    OfflineChecklistEvent,
    "checklistItemId" | "status" | "note" | "retractsClientEventId"
  >,
): Promise<OfflineManifestEnvelope> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope) throw new OfflineManifestError("unavailable");
    if (isOfflineManifestExpired(envelope.snapshot)) {
      throw new OfflineManifestError("expired");
    }
    if (!canRecordOfflineChecklistCheck(envelope.snapshot, input.checklistItemId)) {
      throw new OfflineManifestError("not_allowed");
    }
    envelope.checklistEvents.push({
      ...input,
      clientEventId: crypto.randomUUID(),
      snapshotId: envelope.snapshot.snapshotId,
      snapshotSavedAt: envelope.snapshot.savedAt,
      erasureEpochToken: envelope.snapshot.erasureEpochToken,
      tripId,
      occurredAt: nowDate().toISOString(),
      syncStatus: "pending",
    });
    await persistEnvelope(envelope, undefined, "record");
    return envelope;
  });
}

/**
 * The counter's tap on this device (ADR 20260907-the-counter-survives-offline). Same expiry rule.
 * `retractsClientEventId` is validated only by the server, which holds the newest statement.
 */
export async function appendOfflineArrival(
  tripId: string,
  input: Pick<OfflineArrivalEvent, "bookingId" | "status" | "retractsClientEventId">,
): Promise<OfflineManifestEnvelope> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope) throw new OfflineManifestError("unavailable");
    if (isOfflineManifestExpired(envelope.snapshot)) {
      throw new OfflineManifestError("expired");
    }
    if (!canRecordOfflineArrival(envelope.snapshot, input.bookingId)) {
      throw new OfflineManifestError("not_allowed");
    }
    envelope.arrivalEvents.push({
      ...input,
      clientEventId: crypto.randomUUID(),
      snapshotId: envelope.snapshot.snapshotId,
      snapshotSavedAt: envelope.snapshot.savedAt,
      tripId,
      occurredAt: nowDate().toISOString(),
      syncStatus: "pending",
    });
    await persistEnvelope(envelope, undefined, "record");
    return envelope;
  });
}

/**
 * Dock Wi-Fi can show full bars and carry nothing: a request that neither answers nor fails must not
 * hold every later reconcile.
 */
export const SYNC_TIMEOUT_MS = 10_000;

const SETTLED_STATUSES = ["applied", "duplicate", "rejected"] as const;

function syncResponse(body: unknown): OfflineSyncResponse | null {
  const results = fieldOf(body, "results");
  // mutation-ok: reading results that are no list throws, and a throw is sync_unreachable too
  if (!Array.isArray(results)) return null;
  return {
    results: results.flatMap(syncResult),
    refreshedManifests: fieldOf(body, "refreshedManifests"),
    snapshotRevisions: fieldOf(body, "snapshotRevisions"),
  };
}

function syncResult(result: unknown): OfflineSyncResult[] {
  const clientEventId = fieldOf(result, "clientEventId");
  // mutation-ok: an answer with no id matches no queued tap, kept or dropped
  if (typeof clientEventId !== "string") return [];
  const status = fieldOf(result, "status");
  const storedOccurredAt = fieldOf(result, "storedOccurredAt");
  const reason = fieldOf(result, "reason");
  const disposition = fieldOf(result, "noteDisposition");
  return [
    {
      clientEventId,
      status: isOneOf(SETTLED_STATUSES, status) ? status : "unrecognized",
      ...(typeof storedOccurredAt === "string" ? { storedOccurredAt } : {}),
      ...(typeof reason === "string" ? { reason } : {}),
      ...(disposition
        ? {
            noteDisposition: isOneOf(NOTE_DISPOSITIONS, disposition)
              ? disposition
              : "discarded_unverified_snapshot",
          }
        : {}),
    },
  ];
}

/**
 * One round trip under a deadline covering the body too. Every failure is `sync_unreachable`, except
 * `sync_paused` and `sign_in_required`; all leave events pending with their ids. An abandoned request may
 * still land, which is safe because the server dedupes on `(shop_id, client_event_id)` under each writer's lock.
 */
async function postPendingEvents(batch: {
  expectedShopSlug?: string;
  events: OfflineRollCallEvent[];
  reviewEvents: OfflineRollCallEvent[];
  checklistEvents: OfflineChecklistEvent[];
  arrivalEvents: OfflineArrivalEvent[];
  refreshTripId: string;
}): Promise<OfflineSyncResponse> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    // effect-ok: over the limit when the rule was set
    timer = setTimeout(() => {
      controller.abort();
      reject(new OfflineManifestError("sync_unreachable"));
    }, SYNC_TIMEOUT_MS);
  });
  const roundTrip = (async () => {
    const response = await fetch("/api/offline-manifests/sync", {
      method: "POST",
      headers: { ...ROLL_CALL_PROTOCOL_HEADERS, "content-type": "application/json" },
      body: JSON.stringify({ ...batch, includeStoredInstants: true, includeCausalSnapshots: true }),
      signal: controller.signal,
    });
    if (!response.ok) {
      // The staff session ended: say so rather than "no connection".
      if (response.status === 401) throw new OfflineManifestError("sign_in_required");
      if (response.status === 409 || response.status === 503) {
        const refusal = fieldOf(await response.json().catch(() => null), "error");
        if (response.status === 409 && refusal === "shop_changed")
          throw new OfflineManifestError("shop_changed");
        if (response.status === 503 && refusal === "offline_sync_paused")
          throw new OfflineManifestError("sync_paused");
      }
      throw new OfflineManifestError("sync_unreachable");
    }
    const answer = syncResponse(await response.json());
    if (!answer) throw new OfflineManifestError("sync_unreachable");
    return answer;
  })();
  try {
    // Raced as well as aborted: a fetch that ignores its signal cannot outlast the deadline.
    return await Promise.race([roundTrip, deadline]);
  } catch (error) {
    if (
      error instanceof OfflineManifestError &&
      (error.code === "shop_changed" ||
        error.code === "sync_paused" ||
        error.code === "sign_in_required")
    )
      throw error;
    throw new OfflineManifestError("sync_unreachable");
  } finally {
    clearTimeout(timer);
    void roundTrip.catch(() => undefined);
  }
}

/** Privacy disposal is independent of accepting a new causal snapshot. */
async function discardSyncReceiptNotes(
  tripId: string,
  shopSlug: string,
  tenantRound: number,
  postedIds: ReadonlySet<string>,
  results: OfflineSyncResult[],
) {
  const discarded = new Map(
    results
      .filter(
        (result) =>
          postedIds.has(result.clientEventId) &&
          (result.noteDisposition === "discarded_erasure_cutoff" ||
            result.noteDisposition === "discarded_unverified_snapshot"),
      )
      .map((result) => [result.clientEventId, result.noteDisposition]),
  );
  if (!discarded.size) return;
  await withManifestLock(tripId, async () => {
    const current = await loadOfflineManifest(tripId);
    if (!current || current.snapshot.shop.slug !== shopSlug) return;
    const clear = <T extends OfflineRollCallEvent | OfflineChecklistEvent>(event: T): T => {
      const disposition = discarded.get(event.clientEventId);
      return disposition ? { ...event, note: null, noteDisposition: disposition } : event;
    };
    current.events = current.events.map(clear);
    current.checklistEvents = current.checklistEvents.map(clear);
    if (!(await persistEnvelope(current, tenantRound, "sync")))
      throw new OfflineManifestError("round_superseded");
  });
}

// length-ok: over the limit when the rule was set
export async function syncOfflineManifest(
  tripId: string,
  expectedShopSlug?: string,
  requestTenantRound?: number | null,
  options: { refreshWhenQuiet?: boolean } = {},
): Promise<OfflineManifestEnvelope | null> {
  const envelope = await loadOfflineManifest(tripId);
  if (!envelope) return null;
  const pending = sendableOfflineRollCallEvents(envelope.events);
  const reviewEvents = heldOfflineRollCallNotes(envelope.events);
  const pendingChecklist = envelope.checklistEvents.filter(
    (event) => event.syncStatus === "pending" && !event.reviewRequired,
  );
  const pendingArrivals = envelope.arrivalEvents.filter((event) => event.syncStatus === "pending");
  if ((!options.refreshWhenQuiet && offlineNetworkWorkCount(envelope) === 0) || !navigator.onLine)
    return envelope;
  const tenantRound = requestTenantRound ?? (await beginOfflineTenantVerificationRound());
  const body = await postPendingEvents({
    ...(expectedShopSlug ? { expectedShopSlug } : {}),
    events: pending,
    reviewEvents,
    checklistEvents: pendingChecklist,
    arrivalEvents: pendingArrivals,
    refreshTripId: tripId,
  });
  await discardSyncReceiptNotes(
    tripId,
    envelope.snapshot.shop.slug,
    tenantRound,
    new Set(
      [...pending, ...reviewEvents, ...pendingChecklist, ...pendingArrivals].map(
        (event) => event.clientEventId,
      ),
    ),
    body.results,
  );
  const refreshed = body.refreshedManifests;
  const payload = offlineManifestPayloads(refreshed).find(
    (item) => item.manifests[0]?.trip.id === tripId,
  );
  if (!refreshed || !payload) throw new OfflineManifestError("sync_unreachable");
  if (
    offlineManifestShopSlug(refreshed) !== envelope.snapshot.shop.slug ||
    payload.shop?.slug !== envelope.snapshot.shop.slug
  )
    throw new OfflineManifestError("shop_changed");
  if (!payload.snapshotId || !payload.manifests.every((item) => item.trip.id === tripId))
    throw new OfflineManifestError("sync_unreachable");
  const beforeClaims = offlineSnapshotTokenClaims(envelope.snapshot.erasureEpochToken);
  const receivedClaims = offlineSnapshotTokenClaims(payload.erasureEpochToken);
  if (
    !receivedClaims ||
    (beforeClaims &&
      (receivedClaims.epoch < beforeClaims.epoch ||
        (receivedClaims.epoch === beforeClaims.epoch &&
          receivedClaims.revision <= beforeClaims.revision)))
  ) {
    throw new OfflineManifestError("sync_unreachable");
  }
  // Never settle success against an old frontier.
  await wipeOfflineMedicalAlerts(
    offlineManifestViewerPersonId(refreshed) ?? undefined,
    tenantRound,
  );
  await saveOfflineManifest(payload, {
    keepMedicalAlertWords: offlineManifestMayHoldMedicalAlertWords(refreshed, tripId),
    tenantRound,
  });
  // Both id kinds are `crypto.randomUUID()`, and the route returns one flat `results` list.
  const postedIds = new Set(
    [...pending, ...reviewEvents, ...pendingChecklist, ...pendingArrivals].map(
      (event) => event.clientEventId,
    ),
  );
  const byId = new Map(
    body.results
      .filter((result) => postedIds.has(result.clientEventId))
      .map((result) => [result.clientEventId, result]),
  );
  // Re-read and merge under the lock: writing back the pre-fetch envelope would discard a tap made meanwhile.
  return withManifestLock(tripId, async () => {
    const current = await loadOfflineManifest(tripId);
    if (!current) return null;
    const revision = fieldOf(body.snapshotRevisions, tripId);
    const syncedAtRevision =
      typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
        ? revision
        : undefined;
    const applyResult = <
      T extends {
        clientEventId: string;
        syncedAtRevision?: number;
        reviewRequired?: boolean;
        rejectionReason?: string;
        syncStatus: "pending" | "applied" | "rejected";
      },
    >(
      event: T,
      rollCall = false,
      checklist = false,
    ) => {
      if ((rollCall || checklist) && event.syncStatus !== "pending") return event;
      const result = byId.get(event.clientEventId);
      if (!result)
        return rollCall && postedIds.has(event.clientEventId)
          ? { ...event, reviewRequired: true, rejectionReason: "unanswered_observation" }
          : event;
      if (result.status === "unrecognized")
        return rollCall
          ? { ...event, reviewRequired: true, rejectionReason: "unrecognized_observation" }
          : event;
      const review =
        (rollCall || checklist) &&
        (event.reviewRequired ||
          (result.status === "rejected" &&
            [
              ...(rollCall
                ? [
                    "booking_unavailable",
                    "trip_unavailable",
                    "crew_not_assigned",
                    "causal_dependency_unresolved",
                  ]
                : []),
              "review_required",
            ].includes(result.reason ?? "")));
      return {
        ...event,
        ...(result.noteDisposition ? { note: null } : {}),
        syncStatus: review ? "pending" : result.status === "rejected" ? "rejected" : "applied",
        ...(review ? { reviewRequired: true } : {}),
        rejectionReason: event.reviewRequired ? event.rejectionReason : result.reason,
        ...(!review && result.status !== "rejected" && result.storedOccurredAt
          ? { storedOccurredAt: result.storedOccurredAt }
          : {}),
        // A replayed answer keeps the first revision.
        ...(!review && result.status !== "rejected" && syncedAtRevision !== undefined
          ? { syncedAtRevision: event.syncedAtRevision ?? syncedAtRevision }
          : {}),
        ...(result.noteDisposition ? { noteDisposition: result.noteDisposition } : {}),
      };
    };
    current.events = current.events.map((event) => applyResult(event, true));
    const held = heldOfflineRollCallIds(current.events);
    current.events = current.events.map((event) =>
      event.syncStatus === "pending" && held.has(event.clientEventId) && !event.reviewRequired
        ? { ...event, reviewRequired: true, rejectionReason: "causal_dependency_unresolved" }
        : event,
    );
    current.checklistEvents = current.checklistEvents.map((event) =>
      applyResult(event, false, true),
    );
    current.arrivalEvents = current.arrivalEvents.map((event) => applyResult(event));
    const persisted = await persistEnvelope(current, tenantRound, "sync");
    if (!persisted) throw new OfflineManifestError("round_superseded");
    return current;
  });
}
