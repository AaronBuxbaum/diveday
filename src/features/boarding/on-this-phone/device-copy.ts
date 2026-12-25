import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  type OfflineChecklistEvent,
  type OfflineManifestEnvelope,
  type OfflineRollCallEvent,
  offlineManifestFreshness,
  offlineRollCallReference,
  rejectedOfflineEventCount,
  sendableOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { bookingsNeedingMedicalAlertWords } from "@/lib/boarding/offline-medical-alerts";

const FRESHNESS_KEY = {
  current: "trips.offlineManifestManager.freshnessCurrent",
  aging: "trips.offlineManifestManager.freshnessAging",
  stale: "trips.offlineManifestManager.freshnessStale",
} as const;

/** What the card says of the copy on this phone: what waits, what was refused, and how old it is. */
export function deviceCopyFacts(
  saved: OfflineManifestEnvelope | null,
  expiryPassed: boolean,
  t: StaffTranslator,
) {
  const pending = saved ? sendableOfflineEventCount(saved) : 0;
  const rejected = saved ? rejectedOfflineEventCount(saved) : 0;
  const expired =
    saved !== null && (expiryPassed || Number.isNaN(Date.parse(saved.snapshot.expiresAt)));
  const freshness = !saved
    ? null
    : expired
      ? "stale"
      : offlineManifestFreshness(new Date(saved.snapshot.savedAt));
  const freshnessLabel = expired
    ? t("trips.offlineManifestManager.freshnessExpired")
    : freshness && t(FRESHNESS_KEY[freshness]);
  const pendingWords =
    pending > 0 ? t("trips.offlineManifestManager.pendingSummary", { count: pending }) : null;
  const rejectedWords =
    rejected > 0 ? t("trips.offlineManifestManager.reconcileRejected", { count: rejected }) : null;
  const routine = [
    t("trips.offlineManifestManager.checkingDevice"),
    t("trips.offlineManifestManager.savingMessage"),
    t("trips.offlineManifestManager.reconcileCaughtUp"),
  ];
  return {
    pending,
    rejected,
    freshness,
    freshnessLabel,
    pendingWords,
    rejectedWords,
    holdsMedicalAlerts:
      saved?.medicalAlertsSavedBy !== undefined &&
      bookingsNeedingMedicalAlertWords(saved.snapshot.manifests).length === 0,
    /** What the Deck lifts out of the closed card, or null while the phone is healthy. */
    deckNotice: (message: string): string | null =>
      [
        rejectedWords,
        pendingWords,
        freshness === "stale" || freshness === "aging" ? freshnessLabel : null,
        routine.includes(message) ? null : message,
      ]
        .filter(Boolean)
        .join(" · ") || null,
  };
}

function noteSubject(event: OfflineRollCallEvent | OfflineChecklistEvent, t: StaffTranslator) {
  if ("checklistItemId" in event)
    return t("shared.offlineManifest.reconcile.noteChecklistReference", {
      reference: event.checklistItemId.slice(-8),
    });
  const reference = offlineRollCallReference(event).slice(-8);
  return event.bookingId
    ? t("shared.offlineManifest.reconcile.noteDiverReference", { reference })
    : t("shared.offlineManifest.reconcile.noteCrewReference", { reference });
}

function notePlace(event: OfflineRollCallEvent | OfflineChecklistEvent, t: StaffTranslator) {
  if (!("checkpoint" in event)) return t("shared.offlineManifest.reconcile.checklistLocation");
  return event.checkpoint === "departure"
    ? t("shared.rollCallCheckpoint.departure")
    : t("shared.rollCallCheckpoint.afterDive", {
        n: event.checkpoint.slice("after_dive_".length),
      });
}

/** One line for each mark whose offline note was taken off. */
export function removedNoteEntries(saved: OfflineManifestEnvelope | null, t: StaffTranslator) {
  return [...(saved?.events ?? []), ...(saved?.checklistEvents ?? [])]
    .filter((event) => event.noteDisposition !== undefined)
    .map((event) => ({
      id: event.clientEventId,
      text: t("shared.offlineManifest.reconcile.noteEntry", {
        subject: noteSubject(event, t),
        checkpoint: notePlace(event, t),
        result:
          event.syncStatus === "rejected" || ("reviewRequired" in event && event.reviewRequired)
            ? t("shared.offlineManifest.reconcile.noteMarkNeedsReview")
            : t("shared.offlineManifest.reconcile.noteMarkKept"),
      }),
    }));
}
