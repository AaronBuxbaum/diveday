import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import {
  bookingsNeedingMedicalAlertWords,
  type OfflineMedicalAlertsResponse,
  type OfflineMedicalAlertWords,
} from "@/lib/boarding/offline-medical-alerts";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { OfflineManifestError, saveOfflineMedicalAlerts } from "./storage";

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

/** Written only under the background save's own round, so a sign-out that starts a newer one ends that save. */
export async function saveMissingMedicalAlertWords(
  copy: OfflineManifestEnvelope,
  tenantRound: number,
): Promise<void> {
  const tripId = copy.snapshot.manifests[0]?.trip.id;
  const bookingIds = bookingsNeedingMedicalAlertWords(copy.snapshot.manifests);
  if (!tripId || bookingIds.length === 0) return;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(`/api/offline-manifests/${tripId}/medical-alerts`, {
        method: "POST",
        credentials: "same-origin",
        headers: { ...ROLL_CALL_PROTOCOL_HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ bookingIds }),
      });
      const answer = response.ok ? parsed(await response.json()) : null;
      if (answer) await saveOfflineMedicalAlerts(tripId, answer.words, answer.savedBy, tenantRound);
      return;
    } catch (error) {
      if (error instanceof OfflineManifestError) throw error;
      if (!navigator.onLine) return;
    }
  }
}
