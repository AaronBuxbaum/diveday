import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import {
  bookingsNeedingMedicalAlertWords,
  type OfflineMedicalAlertsResponse,
  type OfflineMedicalAlertWords,
} from "@/lib/boarding/offline-medical-alerts";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { beginOfflineTenantVerificationRound, saveOfflineMedicalAlerts } from "./storage";

const ATTEMPTS = 2;

function parsed(body: unknown): OfflineMedicalAlertsResponse | null {
  const { words, savedBy } = (body ?? {}) as Partial<OfflineMedicalAlertsResponse>;
  if (!words || typeof words !== "object") return null;
  if (!savedBy || typeof savedBy.personId !== "string" || typeof savedBy.name !== "string")
    return null;
  const read: Record<string, OfflineMedicalAlertWords> = {};
  for (const [bookingId, alert] of Object.entries(words)) {
    if (typeof alert?.text === "string" && alert.text && typeof alert.release === "string")
      read[bookingId] = { text: alert.text, release: alert.release };
  }
  return { words: read, savedBy };
}

export async function saveMissingMedicalAlertWords(copy: OfflineManifestEnvelope): Promise<void> {
  const tripId = copy.snapshot.manifests[0]?.trip.id;
  const bookingIds = bookingsNeedingMedicalAlertWords(copy.snapshot.manifests);
  if (!tripId || bookingIds.length === 0) return;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      // A sign-out starts a newer round, so an answer that arrives after it is never written.
      const round = await beginOfflineTenantVerificationRound();
      const response = await fetch(`/api/offline-manifests/${tripId}/medical-alerts`, {
        method: "POST",
        credentials: "same-origin",
        headers: { ...ROLL_CALL_PROTOCOL_HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ bookingIds }),
      });
      const answer = response.ok ? parsed(await response.json()) : null;
      if (answer) await saveOfflineMedicalAlerts(tripId, answer.words, answer.savedBy, round);
      return;
    } catch {
      if (!navigator.onLine) return;
    }
  }
}
