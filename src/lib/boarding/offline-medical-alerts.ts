import { mapNonEmpty } from "@/lib/platform/non-empty-list";
import type { TripManifest } from "./manifest-types";
import type { OfflineManifestPayload, OfflineMedicalAlertsSavedBy } from "./offline-manifests";

export type OfflineMedicalAlertWords = { text: string; release: string };

export type OfflineMedicalAlertsResponse = {
  words: Record<string, OfflineMedicalAlertWords>;
  savedBy: OfflineMedicalAlertsSavedBy;
};

/** The alert's fact alone; the words never ride a server payload (H-20261023-medical-alert-for-the). */
export function offlineMedicalAlert(diver: TripManifest["divers"][number]): {
  medicalAlert?: NonNullable<
    OfflineManifestPayload["manifests"][number]["divers"][number]["medicalAlert"]
  >;
} {
  if (!diver.medicalAlert || diver.identityWithheld) return {};
  return {
    medicalAlert: { release: diver.medicalAlertRelease },
  };
}

/** Sets alerted divers' words and clears the rest; words never add a flag. */
export function withMedicalAlertWords(
  manifests: OfflineManifestPayload["manifests"],
  words: Readonly<Record<string, OfflineMedicalAlertWords>>,
): OfflineManifestPayload["manifests"] {
  return mapNonEmpty(manifests, (manifest) => ({
    ...manifest,
    divers: manifest.divers.map((diver) => {
      if (!diver.medicalAlert) return diver;
      const { release } = diver.medicalAlert;
      const saved = words[diver.bookingId];
      return {
        ...diver,
        medicalAlert: {
          release,
          ...(saved?.text ? { text: saved.text, textRelease: saved.release } : {}),
        },
      };
    }),
  }));
}

export function medicalAlertWordsOf(
  manifests: OfflineManifestPayload["manifests"],
): Record<string, OfflineMedicalAlertWords> {
  const words: Record<string, OfflineMedicalAlertWords> = {};
  for (const manifest of manifests) {
    for (const { bookingId, medicalAlert } of manifest.divers) {
      if (medicalAlert?.text)
        words[bookingId] = { text: medicalAlert.text, release: medicalAlert.textRelease || "" };
    }
  }
  return words;
}

export function bookingsNeedingMedicalAlertWords(
  manifests: OfflineManifestPayload["manifests"],
): string[] {
  const needed = manifests.flatMap((manifest) =>
    manifest.divers
      .filter(
        ({ medicalAlert }) =>
          medicalAlert && (!medicalAlert.text || medicalAlert.textRelease !== medicalAlert.release),
      )
      .map((diver) => diver.bookingId),
  );
  return [...new Set(needed)];
}
