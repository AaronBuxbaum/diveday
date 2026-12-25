import type { NonEmptyList } from "@/lib/platform/non-empty-list";
import type { BoatSafetySection } from "@/lib/safety/boat-safety";
import type { DepartureEmergencyReference } from "@/lib/safety/emergency-reference";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { MINUTE_MS, nowDate } from "@/lib/time/clock";
import type { ArrivalStatus } from "./arrival";
import type { TrainingMarkCleared, TripManifest } from "./manifest-types";
import { heldOfflineRollCallIds } from "./offline-manifest-events";
import type { OfflineManifestSnapshotRequest } from "./offline-manifest-identity";
import type { PreDepartureCheckStatus } from "./pre-departure-check";
import type { ReadinessBlockerCode } from "./readiness";
// The roll-call rules come from `./roll-call`, never `./manifests`: this module is compiled into the
// service worker, and a value import from `manifests.ts` pulls in `node:crypto` (see `./roll-call`).
import type { RollCallEventStatus } from "./roll-call";
import type { RollCallCausalContext } from "./roll-call-causality";

/**
 * The AES-GCM additional data, so an older snapshot fails to decrypt rather than misread
 * (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "OFFLINE_MANIFEST_RECORD_VERSION").
 */
export const OFFLINE_MANIFEST_RECORD_VERSION = 5 as const;

/**
 * The offline app shell's cache generation, bumped whenever a deploy changes that shell; the offline
 * store compares it at runtime to warn a crew holding a stale shell. A bump purges no queued roll call.
 */
export const OFFLINE_MANIFEST_SHELL_VERSION = "v6";

/**
 * Why the service worker sent the captain to the shell (`slow` or `failed`), so the shell says this
 * is the saved list, and the worker serves it from cache at once.
 */
export const OFFLINE_FALLBACK_PARAM = "fallback";

export type OfflineFallbackReason = "slow" | "failed";

/** Null when opened by hand; an unknown value reads as `failed`, never as a live list. */
export function offlineFallbackReason(
  params: Pick<URLSearchParams, "get">,
): OfflineFallbackReason | null {
  const why = params.get(OFFLINE_FALLBACK_PARAM);
  if (why === null) return null;
  return why === "slow" ? "slow" : "failed";
}

/** Keeps the reason, so a trip reached from a swapped-in list still says it is the saved copy. */
export function offlineTripHref(tripId: string, fallback: OfflineFallbackReason | null): string {
  const params = new URLSearchParams({ trip: tripId });
  if (fallback) params.set(OFFLINE_FALLBACK_PARAM, fallback);
  return `/offline-manifest?${params}`;
}

export const OFFLINE_MANIFEST_CURRENT_MS = 15 * MINUTE_MS;

export const OFFLINE_MANIFEST_AGING_MS = 4 * 60 * 60 * 1000;

export const OFFLINE_MANIFEST_MAX_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

// Seven days post-trip (H-20260724-product-now-uses-explicit): lazy expiry on read is the only way a
// device copy goes away.
export const OFFLINE_MANIFEST_POST_TRIP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type OfflineManifestFreshness = "current" | "aging" | "stale";

export type OfflineManifestPayload = {
  /** Snapshot-scoped proof for offline seat observations, keyed by subject and checkpoint. */
  rollCallWitnesses?: Record<string, string>;
  rollCallMeetingDay?: number;
  rollCallMeetingDays?: { startsAt: string; endsAt: string }[];
  selectedRollCallMeetingDay?: number;
  /** Server-issued identifier bound into `erasureEpochToken` for note cutoffs. */
  snapshotId?: string;
  /** HMAC-authenticated shop erasure epoch; clients must carry it unchanged. */
  erasureEpochToken?: string;
  /**
   * The manifest page's payload only: what its rows were read at, traded for a snapshot when the
   * device saves (`claimOfflineManifestSnapshot`); a saved copy never carries it.
   */
  readAt?: OfflineManifestSnapshotRequest;
  /**
   * Later meeting days' roll-call starts (ADR 20261104-roll-call-by-meeting-day); past a boundary
   * the saved results read as the earlier day's (`offlineRollCallAt`).
   */
  rollCallDayBoundaries?: string[];
  /** Carries `emergencyReference`: the crew has no signal in the minute that matters. */
  shop: {
    slug: string;
    name: string;
    timezone: string;
    emergencyReference: DepartureEmergencyReference;
  };
  /** Trip-level, checked once before the boat leaves; absent reads as nothing to check. */
  checklist?: {
    items: Array<{
      id: string;
      label: string;
      check?: {
        state: "checked";
        occurredAt: string;
        recordedByName: string;
        note: string | null;
      };
    }>;
  };
  /** The boat's papers and safety kit, worded at save time: read with no signal or translator. */
  boatSafety?: BoatSafetySection;
  /**
  /** The boat's open snags, worded at save; read-only, since answering one is a checked write. */
  snags?: {
    heading: string;
    items: Array<{
      /** "Radio check: VHF crackles on 16": the line and the crew's words. */
      line: string;
      notedBy: string;
      /** "Ana Ruiz found it still there, …", when a later crew looked. */
      stillThere?: string;
    }>;
  };
  manifests: NonEmptyList<
    Omit<TripManifest, "trip" | "divers" | "crew" | "completeness"> & {
      trip: Omit<TripManifest["trip"], "startsAt" | "endsAt"> & {
        startsAt: string;
        endsAt: string;
      };
      /**
       * Each crew member's person id is the subject of a crew roll-call write (ADR
       * 20260803-per-person-crew-roll-call), so the after-dive checkpoint can close at sea
       * (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "crew").
       */
      crew: Array<
        Pick<TripManifest["crew"][number], "fullName" | "roles"> & {
          id: string;
          /** Teammates by name only, flattened across this person's teams. */
          buddyTeamNames?: string[];
          /** `docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "clashDepartures". */
          clashDepartures?: string[];
          recountRequired?: boolean;
          historicalReviewRequired?: boolean;
          rollCallContext?: RollCallCausalContext;
          rollCall?: {
            state: "boarded" | "not_boarded";
            occurredAt: string;
            recordedByName: string;
            /** Carried forward from an earlier checkpoint, not recorded here. */
            implied?: boolean;
            /** Shown so the crew never writes the same observation twice (ADR 20260828-a-missing-diver-gets-a-sentence). */
            note?: string | null;
          };
        }
      >;
      // `completeness` is not carried: the view recomputes it from local events.
      /**
       * An allow-list, so a new manifest field fails to compile rather than shipping to every crew
       * phone (H-20260730-minimum-age-gate-data). Only what dock-side roll call needs.
       */
      divers: Array<
        Pick<
          TripManifest["divers"][number],
          | "bookingId"
          /** Additive, never a purge of queued events. */
          | "personId"
          | "fullName"
          | "emergencyContactName"
          | "emergencyContactPhone"
          | "rentalFit"
          | "nitroxRequested"
          /** ADR 20261007-participant-types: a snorkeler is called from the surface, a rider never left the deck. */
          | "participantType"
          | "bookedAs"
          /** The crew hand out lunch from the dock copy. */
          | "dietaryNote"
        > & {
          /** Worded at save time; no raw card, age, or verifier data rides here. */
          safetyAdvisoryText?: string;
          /**
           * The counter's one boolean (ADR 20260907-the-counter-survives-offline), no name or time
           * (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "checkedIn").
           */
          checkedIn?: boolean;
          /** A held seat's particulars were cleared at save; the view says they wait for the desk. */
          identityWithheld?: true;
          /** Beside `identityWithheld` only, so the view never reads `emergencyContact*` for it. */
          heldEmergencyContact?: { name: string; phone: string };
          /** The desk released this seat (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "notHere"). */
          notHere?: boolean;
          /** Refines `notHere` (H-20261015-who-may-turn-someone): the desk turned this diver away. */
          turnedAway?: true;
          /**
           * The diver's own "running late" instant and nothing else; display only, hidden once this
           * device boards them (`runningLateOnManifest`). Absent when they said nothing.
           */
          runningLateAt?: string;
          /**
           * The live roll call's two medical warnings, as calendar days only (`medicalWarningDays`,
           * H-20261007-after-physician-says-no; `docs/engineering/code-notes/lib-boarding-offline-manifests.md`,
           * "medicalWarnings").
           */
          medicalWarnings?: {
            refusedOn?: CalendarDate;
            referredOn?: CalendarDate;
            /** A rider under a standing "no" or open referral (H-20261009-rider-snorkeler-medical). */
            ridingNotClearedOn?: CalendarDate;
            ridingReferredOn?: CalendarDate;
          };
          /**
           * The crew's medical alert. The fact rides on every copy; `text` is never in a server
           * payload (H-20261023-medical-alert-for-the): `saveOfflineMedicalAlerts` writes it after a
           * permitted reader's recorded save, and sign-out wipes it. Never on a held seat; gates nothing.
           */
          medicalAlert?: { release?: string; text?: string; textRelease?: string };
          /** A training mark on this seat: a fact and a warning, never a blocker. */
          trainingDive?: {
            courseTitle: string;
            instructorAboard: boolean;
            overRatio?: boolean;
            siteAttributionUnknown?: boolean;
            intro?: boolean;
          };
          /** Who cleared this seat's training mark with forms unsigned, as on the live manifest. */
          trainingMarkCleared?: TrainingMarkCleared;
          /** Dropped at save time; kept for shape parity. */
          email: null;
          /**
           * Teammates by name only (ADR 20260804-buddy-teams): an id would invite computing team
           * divergence, which a snapshot cannot know.
           */
          buddyTeamNames?: string[];
          /** `text` is resolved at save time: no translator offline. */
          readiness: {
            status: "ready" | "blocked";
            blockers: Array<{ code: ReadinessBlockerCode; text: string }>;
          };
          recountRequired?: boolean;
          historicalReviewRequired?: boolean;
          rollCallContext?: RollCallCausalContext;
          rollCall?: {
            state: "boarded" | "not_boarded";
            occurredAt: string;
            recordedByName: string;
            implied?: boolean;
            /** Shown so the crew never writes the same observation twice (ADR 20260828-a-missing-diver-gets-a-sentence). */
            note?: string | null;
          };
        }
      >;
    }
  >;
};

export type OfflineManifestSnapshot = OfflineManifestPayload & {
  version: typeof OFFLINE_MANIFEST_RECORD_VERSION;
  snapshotId: string;
  savedAt: string;
  expiresAt: string;
};

/**
 * One result recorded with no signal, waiting to reach the server. Widened additively, never a
 * discriminated union: events already in a captain's IndexedDB carry `bookingId` alone, and no
 * deploy reaches a phone in a dry bag.
 */
export type OfflineRollCallEvent = {
  /** Snapshot-issued proof, carried unchanged with the observation. */
  rollCallWitness?: string;
  /** Explicit per-seat physical observation; it grants no readiness or desk state. */
  physicalPresenceOnly?: boolean;
  observedEvidenceIds?: string[];
  reconcilesEvidence?: boolean;
  meetingDay?: number;
  clientEventId: string;
  snapshotId: string;
  snapshotSavedAt: string;
  /** Bound to this snapshot id and shop; absent tokens cannot authorize note text. */
  erasureEpochToken?: string;
  tripId: string;
  /** Absent on a crew event. */
  bookingId?: string;
  /** Absent on a diver event. */
  crewPersonId?: string;
  checkpoint: TripManifest["checkpoint"];
  /**
   * `cleared` is the retraction (ADR 20260815-offline-can-unsay-a-missing-diver): taking back a
   * mis-tapped "not back aboard" must not mean claiming a sighting with "Mark aboard".
   */
  status: RollCallEventStatus;
  /**
   * The `clientEventId` a `cleared` takes back (ADR 20260815-an-offline-retraction-names-its-target);
   * it supersedes only that exact target, never by timestamp or delivery order.
   */
  retractsClientEventId?: string;
  /**
   * The crew's observation about someone unaccounted for, queued with the mark because that is when
   * the boat is offshore. Kept only at an after-dive checkpoint, re-applied by the server.
   */
  note?: string | null;
  occurredAt: string;
  /** Committed server time; raw occurredAt still orders this device's queue. */
  storedOccurredAt?: string;
  syncStatus: "pending" | "applied" | "rejected";
  /** The server could not place this observation; keep it pending for manual review. */
  reviewRequired?: boolean;
  /** Separate id for a deliberate live confirmation; retries reuse the same id. */
  reviewConfirmation?: {
    clientEventId: string;
    status: "boarded" | "not_boarded";
    context: { snapshotId: string; meetingDay: number; witness: string };
  };
  /** The original observation remains on the device after live confirmation. */
  reviewResolution?: "confirmed";
  rejectionReason?: string;
  noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
  /** The snapshot revision DiveDay answered at (`offlineEventInCopy`); absent until synced. */
  syncedAtRevision?: number;
};

export function offlineRollCallReference(
  event: Pick<OfflineRollCallEvent, "bookingId" | "crewPersonId" | "clientEventId">,
): string {
  return event.bookingId ?? event.crewPersonId ?? event.clientEventId;
}

/**
 * Who one queued event is about, or null for neither or both: guessing would record a result
 * against the wrong person. `appendOfflineRollCall` and the sync route both refuse null.
 */
export function offlineRollCallSubject(
  event: Pick<OfflineRollCallEvent, "bookingId" | "crewPersonId">,
): { kind: "diver"; bookingId: string } | { kind: "crew"; crewPersonId: string } | null {
  const { bookingId, crewPersonId } = event;
  const hasBooking = typeof bookingId === "string" && bookingId.length > 0;
  const hasCrew = typeof crewPersonId === "string" && crewPersonId.length > 0;
  // Neither or both: no safe reading.
  if (hasBooking && !hasCrew) return { kind: "diver", bookingId };
  if (hasCrew && !hasBooking) return { kind: "crew", crewPersonId };
  return null;
}

/**
 * One queued checklist tap, a sibling array rather than a union with roll call, for the stored-event
 * reason `OfflineRollCallEvent` gives; it rides the same queue and sync.
 */
export type OfflineChecklistEvent = {
  /** The original tap is retained for staff review, not replayed automatically. */
  reviewRequired?: boolean;
  clientEventId: string;
  snapshotId: string;
  snapshotSavedAt: string;
  /** Bound to this snapshot id and shop; absent tokens cannot authorize note text. */
  erasureEpochToken?: string;
  tripId: string;
  checklistItemId: string;
  status: PreDepartureCheckStatus;
  /** Names the `checked` this `cleared` takes back — see `OfflineRollCallEvent.retractsClientEventId`. */
  retractsClientEventId?: string;
  note: string | null;
  occurredAt: string;
  /** Committed server time; raw occurredAt still orders this device's queue. */
  storedOccurredAt?: string;
  syncStatus: "pending" | "applied" | "rejected";
  rejectionReason?: string;
  noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot";
  /** See `OfflineRollCallEvent.syncedAtRevision`. */
  syncedAtRevision?: number;
};

/** A counter arrival recorded with no signal (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "OfflineArrivalEvent"). */
export type OfflineArrivalEvent = {
  clientEventId: string;
  snapshotId: string;
  snapshotSavedAt: string;
  tripId: string;
  /** Crew do not check in. */
  bookingId: string;
  status: ArrivalStatus;
  /** Names the `arrived` this `cleared` takes back — see `OfflineRollCallEvent.retractsClientEventId`. */
  retractsClientEventId?: string;
  occurredAt: string;
  /** Committed server time; raw occurredAt still orders this device's queue. */
  storedOccurredAt?: string;
  syncStatus: "pending" | "applied" | "rejected";
  rejectionReason?: string;
  /** See `OfflineRollCallEvent.syncedAtRevision`. */
  syncedAtRevision?: number;
};

export type OfflineManifestEnvelope = {
  selectedRollCallMeetingDay?: number;
  snapshot: OfflineManifestSnapshot;
  events: OfflineRollCallEvent[];
  checklistEvents: OfflineChecklistEvent[];
  arrivalEvents: OfflineArrivalEvent[];
  /**
   * Who saved the medical alert words onto this copy (H-20261023-medical-alert-for-the); set only by
   * `saveOfflineMedicalAlerts`, wiped with the words on sign-out or another sign-in.
   */
  medicalAlertsSavedBy?: OfflineMedicalAlertsSavedBy;
};

export type OfflineMedicalAlertsSavedBy = { personId: string; name: string; savedAt: string };

/**
 * Everything not yet synced, across all three queues: it decides expiry, the cross-shop purge and
 * the worker's flush, which must agree or evidence is thrown away.
 */
export function pendingOfflineEventCount(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents">,
): number {
  return countOfflineEvents(envelope, "pending");
}

/** Pending observations whose predecessors do not need manual review. */
export function sendableOfflineRollCallEvents(
  events: readonly OfflineRollCallEvent[],
): OfflineRollCallEvent[] {
  const held = heldOfflineRollCallIds(events);
  return events.filter(
    (event) => event.syncStatus === "pending" && !held.has(event.clientEventId.toLowerCase()),
  );
}

export function sendableOfflineEventCount(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents">,
): number {
  return (
    sendableOfflineRollCallEvents(envelope.events).length +
    envelope.checklistEvents.filter(
      (event) => event.syncStatus === "pending" && !event.reviewRequired,
    ).length +
    envelope.arrivalEvents.filter((event) => event.syncStatus === "pending").length
  );
}

/** Held notes still need the normal server-side erasure check on reconnect. */
export function heldOfflineRollCallNotes(
  events: readonly OfflineRollCallEvent[],
): OfflineRollCallEvent[] {
  const held = heldOfflineRollCallIds(events);
  return events.filter(
    (event) =>
      event.syncStatus === "pending" &&
      held.has(event.clientEventId.toLowerCase()) &&
      Boolean(event.note?.trim()),
  );
}

export function offlineNetworkWorkCount(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents">,
): number {
  return sendableOfflineEventCount(envelope) + heldOfflineRollCallNotes(envelope.events).length;
}

/** Refusals waiting to be read, across all three queues. */
export function rejectedOfflineEventCount(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents">,
): number {
  return (
    countOfflineEvents(envelope, "rejected") +
    envelope.events.filter(
      (event) => event.syncStatus === "pending" && event.reviewRequired && !event.reviewResolution,
    ).length +
    envelope.checklistEvents.filter(
      (event) => event.syncStatus === "pending" && event.reviewRequired,
    ).length
  );
}

function countOfflineEvents(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents">,
  status: "pending" | "rejected",
): number {
  const is = (event: { syncStatus: string }) => event.syncStatus === status;
  return (
    envelope.events.filter(is).length +
    envelope.checklistEvents.filter(is).length +
    envelope.arrivalEvents.filter(is).length
  );
}

export function offlineManifestExpiresAt(savedAt: Date, tripEndsAt: Date): Date {
  return new Date(
    Math.min(
      savedAt.getTime() + OFFLINE_MANIFEST_MAX_RETENTION_MS,
      tripEndsAt.getTime() + OFFLINE_MANIFEST_POST_TRIP_RETENTION_MS,
    ),
  );
}

export function offlineManifestFreshness(
  savedAt: Date,
  now: Date = nowDate(),
): OfflineManifestFreshness {
  const age = Math.max(0, now.getTime() - savedAt.getTime());
  if (age <= OFFLINE_MANIFEST_CURRENT_MS) return "current";
  if (age <= OFFLINE_MANIFEST_AGING_MS) return "aging";
  return "stale";
}

/**
 * A copy's age as a magnitude and unit for `Intl.RelativeTimeFormat` (principles.md §4). Floored,
 * which only ever shows on a copy `offlineManifestFreshness` already called not current.
 */
export function offlineManifestAge(
  savedAt: Date,
  now: Date = nowDate(),
): { unit: "minute" | "hour" | "day"; value: number } {
  const minutes = Math.floor(Math.max(0, now.getTime() - savedAt.getTime()) / MINUTE_MS);
  if (minutes < 60) return { unit: "minute", value: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "hour", value: hours };
  return { unit: "day", value: Math.floor(hours / 24) };
}

/**
 * A copy kept past retention only for an unsynced event is not a boarding source
 * (H-20260724-product-now-uses-explicit): show and reconcile, record nothing new.
 */
export function isOfflineManifestExpired(
  snapshot: Pick<OfflineManifestSnapshot, "expiresAt">,
  now: Date = nowDate(),
): boolean {
  return new Date(snapshot.expiresAt) <= now;
}

/**
 * The fail-closed authority for offline roll call, mirroring `recordRollCall`: readiness blocks
 * boarding only at departure (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`,
 * "canRecordOfflineStatus").
 */
export function canRecordOfflineStatus(
  snapshot: OfflineManifestSnapshot,
  bookingId: string,
  status: OfflineRollCallEvent["status"],
  checkpoint: OfflineManifestSnapshot["manifests"][number]["checkpoint"],
  physicalPresenceOnly = false,
): boolean {
  if (physicalPresenceOnly && (status !== "boarded" || checkpoint !== "departure")) return false;
  // A booking id nothing here knows is refused: the event would be a claim about nobody.
  const known = snapshot.manifests.some((manifest) =>
    manifest.divers.some((entry) => entry.bookingId === bookingId),
  );
  if (!known) return false;

  // A real diver can always be recorded not aboard, at any checkpoint: after a dive that is the
  // missing-diver alarm, and nothing may silence it. A retraction likewise
  // (ADR 20260815-offline-can-unsay-a-missing-diver): it boards nobody. The server re-validates.
  if (status === "not_boarded" || status === "cleared") return true;

  // Boarding is answered only from the checkpoint's own manifest; none refuses.
  const diver = snapshot.manifests
    .find((manifest) => manifest.checkpoint === checkpoint)
    ?.divers.find((entry) => entry.bookingId === bookingId);
  if (!diver) return false;
  if (physicalPresenceOnly) return !diver.notHere && !diver.turnedAway;
  if (checkpoint !== "departure") return true;
  return diver.readiness.status === "ready";
}

/**
 * The crew sibling of {@link canRecordOfflineStatus}, kept separate
 * (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "canRecordOfflineCrewStatus").
 */
export function canRecordOfflineCrewStatus(
  snapshot: OfflineManifestSnapshot,
  crewPersonId: string,
  status: OfflineRollCallEvent["status"],
  checkpoint: OfflineManifestSnapshot["manifests"][number]["checkpoint"],
): boolean {
  // An unknown person is refused, as an unknown booking is.
  if (!crewPersonId) return false;
  const known = snapshot.manifests.some((manifest) =>
    manifest.crew.some((member) => member.id === crewPersonId),
  );
  if (!known) return false;

  // The alarm and its retraction are always recordable.
  if (status === "not_boarded" || status === "cleared") return true;

  // Aboard needs the checkpoint's own manifest, with no readiness question for crew.
  return !!snapshot.manifests
    .find((manifest) => manifest.checkpoint === checkpoint)
    ?.crew.some((member) => member.id === crewPersonId);
}

/** Both statements are always allowed for a known item: neither is an alarm or a boarding claim. */
export function canRecordOfflineChecklistCheck(
  snapshot: OfflineManifestSnapshot,
  checklistItemId: string,
): boolean {
  return !!snapshot.checklist?.items.some((item) => item.id === checklistItemId);
}

/** `docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "canRecordOfflineArrival". */
export function canRecordOfflineArrival(
  snapshot: OfflineManifestSnapshot,
  bookingId: string,
): boolean {
  return snapshot.manifests.some((manifest) =>
    manifest.divers.some((entry) => entry.bookingId === bookingId),
  );
}
