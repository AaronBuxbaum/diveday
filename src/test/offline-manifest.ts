import { readinessBlockerText } from "@/i18n/readiness-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineChecklistEvent,
  OfflineManifestEnvelope,
  OfflineManifestSnapshot,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { unavailableReadiness } from "@/lib/boarding/readiness";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";

type OfflineManifest = OfflineManifestSnapshot["manifests"][number];
type OfflineDiver = OfflineManifest["divers"][number];

const SAVED_AT = "2026-07-20T11:00:00.000Z";
const TAPPED_AT = "2026-07-20T11:30:00.000Z";

function unavailableOfflineReadiness(): OfflineDiver["readiness"] {
  const t = staffTranslator("en-US");
  return {
    status: "blocked",
    blockers: unavailableReadiness().blockers.map((blocker) => ({
      code: blocker.code,
      text: readinessBlockerText(t, blocker),
    })),
  };
}

export function anOfflineDiver(overrides: Partial<OfflineDiver> = {}): OfflineDiver {
  const [manifest] = snapshot().manifests;
  return {
    ...manifest.divers[0],
    bookingId: "booking-1",
    readiness: unavailableOfflineReadiness(),
    ...overrides,
  };
}

export function anOfflineManifest(overrides: Partial<OfflineManifest> = {}): OfflineManifest {
  const [manifest] = snapshot().manifests;
  return { ...manifest, ...overrides };
}

export type OfflineEnvelopeOverrides = Omit<Partial<OfflineManifestEnvelope>, "snapshot"> & {
  snapshot?: Partial<OfflineManifestSnapshot>;
};

export function anOfflineManifestEnvelope(
  overrides: OfflineEnvelopeOverrides = {},
): OfflineManifestEnvelope {
  const { snapshot: saved, ...rest } = overrides;
  return {
    snapshot: { ...snapshot(), ...saved },
    events: [],
    checklistEvents: [],
    arrivalEvents: [],
    ...rest,
  };
}

export function anOfflineRollCallEvent(
  overrides: Partial<OfflineRollCallEvent> = {},
): OfflineRollCallEvent {
  return {
    clientEventId: "event-1",
    snapshotId: "snapshot-1",
    snapshotSavedAt: SAVED_AT,
    tripId: "trip-1",
    bookingId: "booking-1",
    checkpoint: "departure",
    status: "boarded",
    note: null,
    occurredAt: TAPPED_AT,
    syncStatus: "pending",
    ...overrides,
  };
}

export function anOfflineChecklistEvent(
  overrides: Partial<OfflineChecklistEvent> = {},
): OfflineChecklistEvent {
  return {
    clientEventId: "check-1",
    snapshotId: "snapshot-1",
    snapshotSavedAt: SAVED_AT,
    tripId: "trip-1",
    checklistItemId: "item-1",
    status: "checked",
    note: null,
    occurredAt: TAPPED_AT,
    syncStatus: "pending",
    ...overrides,
  };
}
