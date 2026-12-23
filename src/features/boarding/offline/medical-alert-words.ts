import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import {
  bookingsNeedingMedicalAlertWords,
  type OfflineMedicalAlertsResponse,
  type OfflineMedicalAlertWords,
} from "@/lib/boarding/offline-medical-alerts";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { fieldOf, isRecord } from "@/lib/platform/unknown-value";
import { OfflineManifestError, saveOfflineMedicalAlerts } from "./storage";

const ATTEMPTS = 2;

function parsed(body: unknown): OfflineMedicalAlertsResponse | null {
  const words = fieldOf(body, "words");
  const savedBy = fieldOf(body, "savedBy");
  const personId = fieldOf(savedBy, "personId");
  const name = fieldOf(savedBy, "name");
  const savedAt = fieldOf(savedBy, "savedAt");
  if (!isRecord(words) || typeof personId !== "string" || typeof name !== "string") return null;
  const read: Record<string, OfflineMedicalAlertWords> = {};
  for (const [bookingId, alert] of Object.entries(words)) {
    const text = fieldOf(alert, "text");
    const release = fieldOf(alert, "release");
    if (typeof text === "string" && typeof release === "string")
      read[bookingId] = { text, release };
  }
  return {
    words: read,
    savedBy: { personId, name, savedAt: typeof savedAt === "string" ? savedAt : "" },
  };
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
