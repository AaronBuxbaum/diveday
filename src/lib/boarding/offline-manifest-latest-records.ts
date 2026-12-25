import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { latestArrival } from "./arrival";
import { offlineStoredInstant } from "./offline-events";
import { offlineEventInCopy } from "./offline-manifest-events";
import type {
  OfflineArrivalEvent,
  OfflineChecklistEvent,
  OfflineManifestSnapshot,
  OfflineRollCallEvent,
} from "./offline-manifests";
import type { RollCallCausalContext } from "./roll-call-causality";
import { causalOfflineResult } from "./roll-call-offline-causality";

/**
 * One seat at the counter as this device shows it: queued taps first, the saved copy behind. A
 * queued `cleared` with nothing beneath must not fall through to the copy's stale `checkedIn`.
 */
export type OfflineArrivalResult = {
  state: "arrived";
  pending: boolean;
  /** See `OfflineRollCallResult.local`. */
  local: boolean;
  /** The event a retraction must name; absent on a saved reading. */
  clientEventId?: string;
};

export function latestOfflineArrival(
  snapshot: OfflineManifestSnapshot,
  bookingId: string,
  queuedEvents: readonly OfflineArrivalEvent[],
): OfflineArrivalResult | undefined {
  // Any refused tap falls back to the saved copy, which is what DiveDay last said;
  // {@link refusedOfflineArrival} names the refusal. Roll call is stricter (`explicitResultAt`),
  // because there a rejection could silence a missing-diver alarm.
  const forBooking = queuedEvents.filter(
    (event) =>
      event.bookingId === bookingId &&
      event.syncStatus !== "rejected" &&
      !offlineEventInCopy(snapshot, event),
  );
  const latestLocal = latestArrival(forBooking);
  if (latestLocal) {
    return {
      state: "arrived",
      pending: latestLocal.syncStatus === "pending",
      local: true,
      clientEventId: latestLocal.clientEventId,
    };
  }
  if (forBooking.some((event) => event.status === "cleared")) return undefined;
  const saved = snapshot.manifests
    .flatMap((manifest) => manifest.divers)
    .find((diver) => diver.bookingId === bookingId);
  return saved?.checkedIn ? { state: "arrived", pending: false, local: false } : undefined;
}

/**
 * Whether the counter still matters: past `hasSailed`'s one-hour buffer the section hides. Queued
 * arrivals still sync and apply.
 */
export function offlineCounterIsOver(
  manifest: { trip: { startsAt: string } },
  now: Date = nowDate(),
): boolean {
  return hasSailed(new Date(manifest.trip.startsAt), now);
}

/** `docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "RefusedOfflineArrival". */
export type RefusedOfflineArrival = { clientEventId: string; reason: string };

export function refusedOfflineArrival(
  bookingId: string,
  queuedEvents: readonly OfflineArrivalEvent[],
): RefusedOfflineArrival | undefined {
  let newest: OfflineArrivalEvent | undefined;
  for (const event of queuedEvents) {
    if (event.bookingId !== bookingId) continue;
    // The sync route's `>=` tie-break.
    if (!newest || event.occurredAt >= newest.occurredAt) newest = event;
  }
  if (newest?.syncStatus !== "rejected") return undefined;
  // mutation-ok: an empty reason and a missing one both read as "", so ?? and || agree
  return { clientEventId: newest.clientEventId, reason: newest.rejectionReason ?? "" };
}

/**
 * One checklist item as this device shows it: queued taps first, the snapshot behind, without roll
 * call's alarm-protecting machinery (see `pre-departure-check.ts`).
 */
export type OfflineChecklistCheckResult = {
  state: "checked";
  occurredAt: string;
  note: string | null;
  pending: boolean;
  /** See `OfflineRollCallResult.local`. */
  local: boolean;
  clientEventId?: string;
  /** Saved readings only: nothing on the device knows who holds it. */
  recordedByName?: string;
};

export function latestOfflineChecklistCheck(
  snapshot: OfflineManifestSnapshot,
  checklistItemId: string,
  queuedEvents: readonly OfflineChecklistEvent[],
): OfflineChecklistCheckResult | undefined {
  // A refused tap does not stand, as at the counter.
  const forItem = queuedEvents.filter(
    (event) =>
      event.checklistItemId === checklistItemId &&
      event.syncStatus !== "rejected" &&
      !event.reviewRequired &&
      !offlineEventInCopy(snapshot, event),
  );
  let newest: OfflineChecklistEvent | undefined;
  // `>=` in queue order, as `latestPreDepartureCheck` and the sync route break ties.
  for (const event of forItem) if (!newest || event.occurredAt >= newest.occurredAt) newest = event;
  const check = snapshot.checklist?.items.find((item) => item.id === checklistItemId)?.check;
  const saved = check ? { ...check, pending: false, local: false } : undefined;
  if (!newest) return saved;
  // A saved tick newer than anything queued stands.
  if (saved && saved.occurredAt > offlineStoredInstant(newest)) return saved;
  // A queued `cleared` must not fall through to the snapshot's stale "checked".
  if (newest.status !== "checked") return undefined;
  return {
    state: "checked",
    occurredAt: offlineStoredInstant(newest),
    note: newest.note,
    pending: newest.syncStatus === "pending",
    local: true,
    clientEventId: newest.clientEventId,
  };
}

/**
 * One person's result at one checkpoint on this device: queued events, then the snapshot, then the
 * carried-forward default. Unlike a {@link RollCallRecord}, `occurredAt` is ISO and `pending` is unsynced.
 */
export type OfflineRollCallResult = {
  evidenceConflict?: boolean;
  causalContext?: RollCallCausalContext;
  state: "boarded" | "not_boarded";
  occurredAt: string;
  pending: boolean;
  implied: boolean;
  /** Saved readings only. */
  recordedByName?: string;
  /** The crew's observation from whichever statement this reading came from; absent when carried forward. */
  note?: string | null;
  /** Tapped on this device (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "local"). */
  local: boolean;
  /**
   * The queued event a retraction must name (ADR 20260815-an-offline-retraction-names-its-target);
   * undefined for a snapshot reading, which no control may retract.
   */
  clientEventId?: string;
};

export function latestOfflineRollCall(
  snapshot: OfflineManifestSnapshot,
  events: readonly OfflineRollCallEvent[],
  bookingId: string,
  checkpoint: OfflineManifestSnapshot["manifests"][number]["checkpoint"],
  _now: Date = nowDate(),
): OfflineRollCallResult | undefined {
  return causalOfflineResult(snapshot, events, { bookingId }, checkpoint);
}

/**
 * The crew sibling of {@link latestOfflineRollCall}, separate so the subject spaces never mix.
 * Absence is awaiting, never accounted for.
 */
export function latestOfflineCrewRollCall(
  snapshot: OfflineManifestSnapshot,
  events: readonly OfflineRollCallEvent[],
  crewPersonId: string,
  checkpoint: OfflineManifestSnapshot["manifests"][number]["checkpoint"],
  _now: Date = nowDate(),
): OfflineRollCallResult | undefined {
  return causalOfflineResult(snapshot, events, { crewPersonId }, checkpoint);
}
