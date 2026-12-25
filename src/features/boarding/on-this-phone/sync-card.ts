import type { useRouter } from "next/navigation";
import type { Dispatch, SetStateAction } from "react";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  type OfflineManifestEnvelope,
  type OfflineManifestPayload,
  rejectedOfflineEventCount,
  sendableOfflineEventCount,
} from "@/lib/boarding/offline-manifests";

type Current<T> = { readonly current: T };

/** What a save turn and a send turn both read and write on the "On this phone" card. */
export type SyncCard = {
  tripId: string;
  t: StaffTranslator;
  router: ReturnType<typeof useRouter>;
  payload: Current<OfflineManifestPayload>;
  savedRevision: Current<symbol>;
  /** False when something else wrote the copy after `expectedRevision`: nothing was shown. */
  setSaved: (envelope: OfflineManifestEnvelope | null, expectedRevision?: symbol) => boolean;
  /**
   * Pending and rejected counts as of the last reconcile. Events are never removed from the envelope, so
   * only a change in these counts may narrate or refresh; otherwise refresh and reconcile loop forever.
   */
  counters: { current: QueueCounts };
  setMessage: Dispatch<SetStateAction<string>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
};

type QueueCounts = { pending: number; rejected: number; cutoff: number; unverified: number };

function noteDispositionCount(
  envelope: OfflineManifestEnvelope | null,
  disposition: "discarded_erasure_cutoff" | "discarded_unverified_snapshot",
) {
  return envelope
    ? [...envelope.events, ...envelope.checklistEvents].filter(
        (event) => event.noteDisposition === disposition,
      ).length
    : 0;
}

export function queueCounts(envelope: OfflineManifestEnvelope | null): QueueCounts {
  return {
    pending: envelope ? sendableOfflineEventCount(envelope) : 0,
    rejected: envelope ? rejectedOfflineEventCount(envelope) : 0,
    cutoff: noteDispositionCount(envelope, "discarded_erasure_cutoff"),
    unverified: noteDispositionCount(envelope, "discarded_unverified_snapshot"),
  };
}

/** A changed shop or a newer verification round took the write: nothing to report. */
export function failureMessage(error: unknown, otherwise: string, t: StaffTranslator): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  if (code === "shop_changed" || code === "round_superseded") return "";
  if (code === "sync_paused") return t("shared.offlineManifest.reconcile.syncPaused");
  if (code === "sign_in_required") return t("trips.offlineManifestManager.reconcileSignIn");
  return otherwise;
}

/** What the card says of the copy it holds while there is no signal. */
export function offlineCopyMessage(
  t: StaffTranslator,
  envelope: OfflineManifestEnvelope | null,
): string {
  return t(
    envelope
      ? "trips.offlineManifestManager.offlineWithSavedCopy"
      : "trips.offlineManifestManager.offlineNoSavedCopy",
  );
}
