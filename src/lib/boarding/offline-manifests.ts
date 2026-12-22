import { type DepthAdvisory, depthAdvisoryIn } from "@/lib/boarding/findings";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import type { BoatSafetySection } from "@/lib/safety/boat-safety";
import type { DepartureEmergencyReference } from "@/lib/safety/emergency-reference";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { MINUTE_MS, nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { medicalWarningDays } from "@/lib/waivers/waivers";
import { type ArrivalStatus, latestArrival } from "./arrival";
import type { TrainingMarkCleared, TripManifest } from "./manifest-types";
import { offlineStoredInstant } from "./offline-events";
import type { PreDepartureCheckStatus } from "./pre-departure-check";
import type { ReadinessBlocker, ReadinessBlockerCode } from "./readiness";
// The roll-call rules come from `./roll-call`, never `./manifests`: this module is compiled into the
// service worker, and a value import from `manifests.ts` pulls in `node:crypto` (see `./roll-call`).
import type { RollCallEventStatus, RollCallRecord } from "./roll-call";
import type { RollCallCausalContext } from "./roll-call-causality";
import { causalOfflineResult } from "./roll-call-offline-causality";
import { ROLL_CALL_PROTOCOL_HEADERS } from "./roll-call-protocol";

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
  manifests: Array<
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
          medicalAlert?: { text?: string };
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
  /** The snapshot revision DiveDay answered at ({@link offlineEventInCopy}); absent until synced. */
  syncedAtRevision?: number;
};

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

/** A snapshot token's claimed epoch and revision, unverified: a device-side comparison only. */
export function offlineSnapshotTokenClaims(
  token: string | undefined,
): { epoch: number; revision: number } | null {
  if (!token) return null;
  const match = /^(\d{1,16})\.(\d{1,16})\.[A-Za-z0-9_-]{43}$/.exec(token);
  if (!match) return null;
  const epoch = Number(match[1]);
  const revision = Number(match[2]);
  if (
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    String(epoch) !== match[1] ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    String(revision) !== match[2]
  ) {
    return null;
  }
  return { epoch, revision };
}

/**
 * Whether the saved copy already holds DiveDay's answer to this tap. No clock decides: the copy must
 * be two or more snapshot revisions past the sync answer, since a refresh and a sync can cross.
 */
export function offlineEventInCopy(
  snapshot: Pick<OfflineManifestSnapshot, "erasureEpochToken" | "readAt">,
  event: { syncStatus: "pending" | "applied" | "rejected"; syncedAtRevision?: number },
): boolean {
  if (event.syncStatus !== "applied" || event.syncedAtRevision === undefined) return false;
  const issuedAs = snapshot.readAt && snapshot.readAt.snapshotRevision + 1;
  const revision = issuedAs ?? offlineSnapshotTokenClaims(snapshot.erasureEpochToken)?.revision;
  return revision !== undefined && revision >= event.syncedAtRevision + 2;
}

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

/** The words by booking id, and the reader as the copy records them. */
export type OfflineMedicalAlertsResponse = {
  texts: Record<string, string>;
  savedBy: OfflineMedicalAlertsSavedBy;
};

/** Sets alerted divers' words from `texts` and clears the rest; words never add a flag. */
export function withMedicalAlertWords(
  manifests: OfflineManifestPayload["manifests"],
  texts: Readonly<Record<string, string>>,
): OfflineManifestPayload["manifests"] {
  return manifests.map((manifest) => ({
    ...manifest,
    divers: manifest.divers.map((diver) => {
      if (!diver.medicalAlert) return diver;
      const text = Object.hasOwn(texts, diver.bookingId) ? texts[diver.bookingId] : undefined;
      return { ...diver, medicalAlert: text ? { text } : {} };
    }),
  }));
}

export function medicalAlertWordsOf(
  manifests: OfflineManifestPayload["manifests"],
): Record<string, string> {
  const texts: Record<string, string> = {};
  for (const manifest of manifests) {
    for (const diver of manifest.divers) {
      if (diver.medicalAlert?.text) texts[diver.bookingId] = diver.medicalAlert.text;
    }
  }
  return texts;
}

/**
 * Everything not yet synced, across all three queues: it decides expiry, the cross-shop purge and
 * the worker's flush, which must agree or evidence is thrown away.
 */
export function pendingOfflineEventCount(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents" | "arrivalEvents">,
): number {
  return countOfflineEvents(envelope, "pending");
}

/** A review item and every observation depending on it must stay unresolved. */
export function heldOfflineRollCallIds(events: readonly OfflineRollCallEvent[]): Set<string> {
  const held = new Set(
    events
      .filter((event) => event.reviewRequired)
      .map((event) => event.clientEventId.toLowerCase()),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const event of events) {
      const id = event.clientEventId.toLowerCase();
      if (held.has(id)) continue;
      const dependencies = [
        ...(event.observedEvidenceIds ?? [])
          .filter((item) => item.toLowerCase().startsWith("client:"))
          .map((item) => item.slice(7).toLowerCase()),
        ...(event.retractsClientEventId ? [event.retractsClientEventId.toLowerCase()] : []),
      ];
      if (dependencies.some((dependency) => held.has(dependency))) {
        held.add(id);
        changed = true;
      }
    }
  }
  return held;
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

/**
 * `GET /api/offline-manifests/upcoming`'s answer, declared once so both readers fail `tsc` (including
 * `-p src/worker`) when the route's shape changes; a cast believes anything.
 */
export type OfflineManifestUpcomingResponse = {
  shop: OfflineManifestPayload["shop"];
  payloads: OfflineManifestPayload[];
  /** Who asked: a device holding another person's alert words wipes them first. */
  viewer: { personId: string };
  /**
   * Per departure, whether this viewer may still hold its alert words, read live: a refresh drops
   * them for anyone taken off the boat (H-20261023-medical-alert-for-the).
   */
  mayHoldMedicalAlertWords: Record<string, boolean>;
};

/** Which shop this browser is signed in as, and nothing else: a type of its own so it never grows names. */
export type OfflineManifestIdentityResponse = {
  shop: { slug: string };
};

/** The 401, with the worker's words in the reader's language: the worker cannot reach the bundles. */
export type OfflineManifestSignedOutResponse = {
  error: "authentication_required";
  signIn: { title: string; body: string };
};

export const OFFLINE_MANIFEST_SIGN_IN_PATH = `/sign-in?callbackUrl=${encodeURIComponent("/offline-manifest")}`;

export function isOfflineManifestReturn(value: string | null | undefined): boolean {
  return value === "/offline-manifest";
}

/** A shop, `signedOut`, or null when no answer could be had. */
export type OfflineManifestIdentity =
  | { shopSlug: string }
  | { signedOut: true; words: { title: string; body: string } | null }
  | null;

/**
 * The tenant slug from an unvalidated body, or null. A cast would yield `undefined` for `{}`, and
 * `purgeOfflineManifestsExceptShop("")` would purge every saved roster; "could not tell" is never a slug.
 */
export function offlineManifestShopSlug(body: unknown): string | null {
  // Off the route's declared type, so a renamed key fails `tsc` here.
  const { shop } = (body ?? {}) as Partial<OfflineManifestIdentityResponse>;
  const slug: unknown = shop?.slug;
  return typeof slug === "string" && slug.length > 0 ? slug : null;
}

/** Who asked, from an unvalidated body; null runs no wipe-for-another-person round. */
export function offlineManifestViewerPersonId(body: unknown): string | null {
  const { viewer } = (body ?? {}) as Partial<OfflineManifestUpcomingResponse>;
  const personId: unknown = viewer?.personId;
  return typeof personId === "string" && personId.length > 0 ? personId : null;
}

/** Anything but an explicit `true` drops the words. */
export function offlineManifestMayHoldMedicalAlertWords(
  body: unknown,
  tripId: string | undefined,
): boolean {
  if (!tripId) return false;
  const { mayHoldMedicalAlertWords } = (body ?? {}) as Partial<OfflineManifestUpcomingResponse>;
  if (typeof mayHoldMedicalAlertWords !== "object" || mayHoldMedicalAlertWords === null) {
    return false;
  }
  return (
    Object.hasOwn(mayHoldMedicalAlertWords, tripId) && mayHoldMedicalAlertWords[tripId] === true
  );
}

/** The board from an unvalidated body, or an empty array; each payload is checked on save. */
export function offlineManifestPayloads(body: unknown): OfflineManifestPayload[] {
  const { payloads } = (body ?? {}) as Partial<OfflineManifestUpcomingResponse>;
  return Array.isArray(payloads) ? payloads : [];
}

/** `navigator.onLine` is not an answer: a hung lookup would stall the purge and the reconcile. */
const TENANT_LOOKUP_TIMEOUT_MS = 10_000;

function safetyAdvisory(
  diver: TripManifest["divers"][number],
  resolve: ((advisory: DepthAdvisory) => string) | undefined,
): { safetyAdvisoryText?: string } {
  if (!resolve || diver.identityWithheld) return {};
  const advisory = depthAdvisoryIn(diver.advisories);
  return advisory ? { safetyAdvisoryText: resolve(advisory) } : {};
}

/**
 * Server-verified tenant, never a slug read off a held snapshot
 * (`docs/engineering/code-notes/lib-boarding-offline-manifests.md`, "fetchOfflineManifestIdentity").
 */
export async function fetchOfflineManifestIdentity(): Promise<OfflineManifestIdentity> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TENANT_LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch("/api/offline-manifests/identity", {
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (response.status === 401) {
      const body = (await response
        .json()
        .catch(() => null)) as Partial<OfflineManifestSignedOutResponse> | null;
      const words = body?.signIn;
      return {
        signedOut: true,
        words:
          typeof words?.title === "string" && typeof words.body === "string"
            ? { title: words.title, body: words.body }
            : null,
      };
    }
    if (!response.ok) return null;
    const shopSlug = offlineManifestShopSlug(await response.json());
    return shopSlug ? { shopSlug } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchOfflineManifestShopSlug(): Promise<string | null> {
  const identity = await fetchOfflineManifestIdentity();
  return identity && "shopSlug" in identity ? identity.shopSlug : null;
}

/** What the page read its rows at: the erasure epoch and the snapshot revision (0 before any copy). */
export type OfflineManifestSnapshotRequest = {
  erasureEpoch: number;
  snapshotRevision: number;
  coherentSchedule?: true;
};

export type OfflineManifestSnapshotResponse = { snapshotId: string; erasureEpochToken: string };

/** Its 409: the page's rows are older than the server now holds. */
export const OFFLINE_MANIFEST_STALE_READ = "stale_read";

function offlineManifestSnapshotIssued(body: unknown): OfflineManifestSnapshotResponse | null {
  if (!body || typeof body !== "object") return null;
  const { snapshotId, erasureEpochToken } = body as Partial<OfflineManifestSnapshotResponse>;
  return typeof snapshotId === "string" && typeof erasureEpochToken === "string"
    ? { snapshotId, erasureEpochToken }
    : null;
}

/**
 * Makes the page's payload a savable copy, issued under the erasure fence. `"stale_read"`: an erasure
 * or newer copy landed after the read, so the caller re-reads; null: nothing is saved.
 */
export async function claimOfflineManifestSnapshot(
  payload: OfflineManifestPayload,
  options?: { onStale?: () => void },
): Promise<OfflineManifestPayload | typeof OFFLINE_MANIFEST_STALE_READ | null> {
  const { readAt, ...rest } = payload;
  if (readAt === undefined) return payload;
  const trip = payload.manifests[0]?.trip;
  const tripId = trip?.id;
  if (!tripId) return null;
  if (readAt.coherentSchedule !== true) return null;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TENANT_LOOKUP_TIMEOUT_MS);
  try {
    const body = {
      erasureEpoch: readAt.erasureEpoch,
      snapshotRevision: readAt.snapshotRevision,
      schedule: {
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        meetingWindows: payload.rollCallMeetingDays ?? [],
      },
    };
    const response = await fetch(`/api/offline-manifests/${encodeURIComponent(tripId)}/snapshot`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...ROLL_CALL_PROTOCOL_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (response.status === 409) {
      options?.onStale?.();
      return OFFLINE_MANIFEST_STALE_READ;
    }
    if (!response.ok) return null;
    const issued = offlineManifestSnapshotIssued(await response.json());
    return issued ? { ...rest, ...issued } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export type OfflineManifestShop = OfflineManifestPayload["shop"] & {
  buddyTeamsEnabled?: boolean;
};

export function serializeManifests(
  manifests: readonly TripManifest[],
  shop: OfflineManifestShop,
  /** The crew's sentence for a blocker (`crewBlockerText`). */
  resolveBlockerText: (blocker: ReadinessBlocker, diver: TripManifest["divers"][number]) => string,
  checklist: ReadonlyArray<{
    id: string;
    label: string;
    check?: { occurredAt: Date; recordedByName: string; note: string | null };
  }> = [],
  boatSafety: BoatSafetySection | null = null,
  snags?: OfflineManifestPayload["snags"],
  /** One resolved sentence per depth advisory, for confirmed seats only; never gates. */
  resolveJuniorAdvisory?: (advisory: DepthAdvisory) => string,
): OfflineManifestPayload {
  const { buddyTeamsEnabled, ...savedShop } = shop;
  const includeBuddyTeams = buddyTeamsEnabled !== false;
  return {
    rollCallMeetingDay:
      manifests[0]?.divers[0]?.rollCallContext?.meetingDay ??
      manifests[0]?.crew[0]?.rollCallContext?.meetingDay ??
      0,
    shop: savedShop,
    ...(boatSafety ? { boatSafety } : {}),
    ...(snags && snags.items.length > 0 ? { snags } : {}),
    checklist: {
      items: checklist.map((item) => ({
        id: item.id,
        label: item.label,
        check: item.check
          ? {
              state: "checked" as const,
              occurredAt: item.check.occurredAt.toISOString(),
              recordedByName: item.check.recordedByName,
              note: item.check.note,
            }
          : undefined,
      })),
    },
    manifests: manifests.map(({ completeness: _completeness, ...manifest }) => ({
      ...manifest,
      trip: {
        ...manifest.trip,
        startsAt: manifest.trip.startsAt.toISOString(),
        endsAt: manifest.trip.endsAt.toISOString(),
      },
      crew: manifest.crew.map((member) => ({
        id: member.id,
        fullName: member.fullName,
        roles: member.roles,
        ...(member.recountRequired ? { recountRequired: true } : {}),
        ...(member.historicalReviewRequired ? { historicalReviewRequired: true } : {}),
        // Names only, de-duplicated.
        ...(includeBuddyTeams
          ? {
              buddyTeamNames: [
                ...new Set(
                  (member.buddyTeams ?? []).flatMap((team) =>
                    team.others.map((other) => other.fullName),
                  ),
                ),
              ],
            }
          : {}),
        ...(member.clashes && member.clashes.length > 0
          ? { clashDepartures: member.clashes.map((clash) => clash.title) }
          : {}),
        rollCallContext: member.rollCallContext,
        rollCall: member.rollCall
          ? {
              state: member.rollCall.state,
              occurredAt: member.rollCall.occurredAt.toISOString(),
              recordedByName: member.rollCall.recordedByName,
              implied: member.rollCall.implied ?? false,
              ...(member.rollCall.note ? { note: member.rollCall.note } : {}),
            }
          : undefined,
      })),
      // Field by field, matching the allow-list: no age, minor status or birthday
      // (H-20260730-minimum-age-gate-data). A held seat is withheld first
      // (H-20260916-unconfirmed-identity-withhold-cost).
      divers: manifest.divers.map(withholdHeldSeatParticulars).map((diver) => ({
        bookingId: diver.bookingId,
        ...(diver.personId && !diver.identityWithheld ? { personId: diver.personId } : {}),
        fullName: diver.fullName,
        ...(diver.recountRequired ? { recountRequired: true } : {}),
        ...(diver.historicalReviewRequired ? { historicalReviewRequired: true } : {}),
        ...(diver.identityWithheld ? { identityWithheld: true as const } : {}),
        ...(diver.identityWithheld && diver.heldEmergencyContact
          ? { heldEmergencyContact: diver.heldEmergencyContact }
          : {}),
        emergencyContactName: diver.emergencyContactName,
        emergencyContactPhone: diver.emergencyContactPhone,
        rentalFit: diver.rentalFit,
        nitroxRequested: diver.nitroxRequested,
        ...safetyAdvisory(diver, resolveJuniorAdvisory),
        participantType: diver.participantType,
        bookedAs: diver.bookedAs,
        ...(diver.dietaryNote ? { dietaryNote: diver.dietaryNote } : {}),
        checkedIn: diver.checkedIn,
        notHere: diver.notHere,
        ...(diver.notHere && diver.turnedAway ? { turnedAway: true as const } : {}),
        ...(diver.runningLateAt ? { runningLateAt: diver.runningLateAt.toISOString() } : {}),
        ...offlineMedicalWarnings(diver.medicalWaiver, shop.timezone, diver.riderMedicalHold),
        ...offlineMedicalAlert(diver),
        ...(!diver.identityWithheld && diver.trainingDive
          ? { trainingDive: diver.trainingDive }
          : {}),
        ...(diver.trainingMarkCleared ? { trainingMarkCleared: diver.trainingMarkCleared } : {}),
        // Names only: the dock copy must not be able to compute divergence.
        ...(includeBuddyTeams
          ? { buddyTeamNames: (diver.buddyTeam?.others ?? []).map((other) => other.fullName) }
          : {}),
        email: null as null,
        readiness: {
          status: diver.readiness.status,
          blockers: diver.readiness.blockers.map((blocker) => ({
            code: blocker.code,
            text: resolveBlockerText(blocker, diver),
          })),
        },
        rollCallContext: diver.rollCallContext,
        rollCall: diver.rollCall
          ? {
              state: diver.rollCall.state,
              occurredAt: diver.rollCall.occurredAt.toISOString(),
              recordedByName: diver.rollCall.recordedByName,
              // A carried-forward default must never read as an explicit result.
              implied: diver.rollCall.implied ?? false,
              ...(diver.rollCall.note ? { note: diver.rollCall.note } : {}),
            }
          : undefined,
      })),
    })),
  };
}

/** The days the live roll call warns on, and nothing else; empty when none. */
function offlineMedicalWarnings(
  mark: TripManifest["divers"][number]["medicalWaiver"],
  timeZone: string,
  riderHold: TripManifest["divers"][number]["riderMedicalHold"],
): { medicalWarnings?: NonNullable<OfflineDiverRow["medicalWarnings"]> } {
  const days = medicalWarningDays(mark, timeZone, riderHold);
  return Object.keys(days).length > 0 ? { medicalWarnings: days } : {};
}

type OfflineDiverRow = OfflineManifestPayload["manifests"][number]["divers"][number];

/** The alert's fact alone; the words never ride a server payload (H-20261023-medical-alert-for-the). */
function offlineMedicalAlert(diver: TripManifest["divers"][number]): {
  medicalAlert?: NonNullable<OfflineDiverRow["medicalAlert"]>;
} {
  if (!diver.medicalAlert || diver.identityWithheld) return {};
  return { medicalAlert: {} };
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
