"use client";
import {
  canRecordOfflineArrival,
  canRecordOfflineChecklistCheck,
  canRecordOfflineCrewStatus,
  canRecordOfflineStatus,
  heldOfflineRollCallIds,
  heldOfflineRollCallNotes,
  isOfflineManifestExpired,
  type OfflineArrivalEvent,
  type OfflineChecklistEvent,
  type OfflineManifestEnvelope,
  type OfflineRollCallEvent,
  offlineManifestMayHoldMedicalAlertWords,
  offlineManifestPayloads,
  offlineManifestShopSlug,
  offlineManifestViewerPersonId,
  offlineNetworkWorkCount,
  offlineRollCallSubject,
  offlineSnapshotTokenClaims,
  sendableOfflineRollCallEvents,
} from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { nowDate } from "@/lib/time/clock";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  OfflineManifestError,
  type OfflineSyncResponse,
  type OfflineSyncResult,
  persistEnvelope,
  saveOfflineManifest,
  wipeOfflineMedicalAlerts,
  withManifestLock,
} from "./storage";

/**
 * Queue one roll-call result on this device — a diver's or a crew member's.
 *
 * The subject comes in as the two optional fields `OfflineRollCallEvent` now
 * carries, and is read exactly once, through `offlineRollCallSubject`. An input
 * naming neither or both is refused as `not_allowed` rather than written: an
 * event nobody can attribute is worse than no event, because it survives in
 * storage, syncs, and is a claim about the one thing this surface exists to
 * record.
 *
 * A `cleared` names the exact statement it withdraws. Its identity and
 * observed basis are captured at tap and preserved while queued; only the
 * server validates the named target in the tenant/subject/checkpoint scope.
 * Receipt order and clocks cannot retarget it to another crew member's fact.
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
  // A deliberate delayed entry is an audit instant, never causal observation.
  // Reject a malformed/future selection before writing the encrypted queue.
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
    // A snapshot kept alive past its retention window (loadOfflineManifest
    // preserves one that still has an unsynced event) is not a boarding
    // source — the H-20260724-product-now-uses-explicit stop rule treats expired the same as missing. It
    // stays readable so its pending evidence can still reconcile, but
    // records no new roll call.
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

/**
 * Queue one tap against one checklist item — `appendOfflineRollCall`'s
 * sibling, narrowed to the simpler subject `OfflineChecklistEvent` carries
 * (see that type's doc comment for why this is a second array rather than a
 * widened roll-call event).
 */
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
 * Queue one tap at the counter on this device — `appendOfflineChecklistCheck`'s
 * sibling, narrowed to a seat (ADR 20260907-the-counter-survives-offline).
 *
 * The same expiry rule the two recorders beside it apply: a copy kept alive
 * past its retention window only because it still holds unsynced evidence is
 * readable so that evidence can reconcile, and records nothing new.
 *
 * `retractsClientEventId` rides along on a `cleared` and names the arrival it
 * takes back. Nothing is validated about it here, for the same reason roll
 * call validates nothing about its own: the only honest check is against the
 * newest statement the *server* holds, and this function runs where there is
 * no server.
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
 * How long one sync waits for the server before it gives up and leaves the
 * events for the next pass. Dock Wi-Fi can show full bars and carry nothing,
 * and on that network a request neither answers nor fails: it waits, and
 * every later reconcile on the page used to wait behind it until a reload.
 * Ten seconds is long enough for a cold database and a full boat's batch.
 */
export const SYNC_TIMEOUT_MS = 10_000;

/**
 * The one round trip, under a deadline that covers the reply's body as well
 * as its headers. Every way it can fail — no answer, an error status, a body
 * that stops halfway, a body that is not JSON — is the same
 * `sync_unreachable`, except an explicit maintenance refusal returns
 * `sync_paused` and a signed-out session `sign_in_required`. All leave events
 * pending with their original IDs.
 *
 * Giving up does not mean the server never got it. A request abandoned here
 * may still have landed, or still be running, which is safe only because the
 * next pass resends the same ids and the server dedupes on
 * `(shop_id, client_event_id)` (the unique indexes in
 * `src/db/schema/dive-day.ts`): each writer asks again under its lock, so a
 * resend that overlaps the abandoned request is answered as a duplicate
 * instead of a second row, a 500, or a refusal (`roll-call.postgres.test.ts`).
 */
async function postPendingEvents(batch: {
  /** Client's server-verified tenant at sync start; comparison only, never authority. */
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
      // The staff session ended (12 idle hours): no retry sends these until
      // someone signs in again, so say that rather than "no connection".
      if (response.status === 401) throw new OfflineManifestError("sign_in_required");
      if (response.status === 409 || response.status === 503) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (response.status === 409 && body?.error === "shop_changed")
          throw new OfflineManifestError("shop_changed");
        if (response.status === 503 && body?.error === "offline_sync_paused")
          throw new OfflineManifestError("sync_paused");
      }
      throw new OfflineManifestError("sync_unreachable");
    }
    return (await response.json()) as OfflineSyncResponse;
  })();
  try {
    // Raced as well as aborted: a fetch (or a body stream) that ignores its
    // signal still cannot hold this past the deadline.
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
    roundTrip.catch(() => undefined);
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
      throw new OfflineManifestError("shop_changed");
  });
}

export async function syncOfflineManifest(
  tripId: string,
  expectedShopSlug?: string,
  requestTenantRound?: number,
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
  // Never settle success against an old frontier. Saving uses the existing
  // locked merge and erasure/medical-viewer gates, preserving concurrent taps.
  await wipeOfflineMedicalAlerts(
    offlineManifestViewerPersonId(refreshed) ?? undefined,
    tenantRound,
  );
  await saveOfflineManifest(payload, {
    keepMedicalAlertWords: offlineManifestMayHoldMedicalAlertWords(refreshed, tripId),
    tenantRound,
  });
  // One map for both arrays: a roll-call event id and a checklist event id are
  // both `crypto.randomUUID()`, so they never collide, and the sync route
  // returns one flat `results` list naming whichever kind each id belongs to.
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
  // Re-read and merge under the lock instead of writing back the envelope
  // read before the network round-trip: a concurrent appendOfflineRollCall
  // (this tab or another) could have recorded a new pending event while the
  // request was in flight, and writing the pre-fetch snapshot would discard it.
  return withManifestLock(tripId, async () => {
    const current = await loadOfflineManifest(tripId);
    if (!current) return null;
    const revision = body.snapshotRevisions?.[tripId];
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
      if (
        result.status !== "applied" &&
        result.status !== "duplicate" &&
        result.status !== "rejected"
      )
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
        // The revision DiveDay held this event by (`offlineEventInCopy`). A
        // replayed answer keeps the first one, which was already true.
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
    if (!persisted) throw new OfflineManifestError("shop_changed");
    return current;
  });
}
