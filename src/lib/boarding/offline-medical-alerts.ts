import type { OfflineManifestPayload, OfflineMedicalAlertsSavedBy } from "./offline-manifests";

export type OfflineMedicalAlertWords = { text: string; release: string };

export type OfflineMedicalAlertsResponse = {
  words: Record<string, OfflineMedicalAlertWords>;
  savedBy: OfflineMedicalAlertsSavedBy;
};

/** Sets alerted divers' words and clears the rest; words never add a flag. */
export function withMedicalAlertWords(
  manifests: OfflineManifestPayload["manifests"],
  words: Readonly<Record<string, OfflineMedicalAlertWords>>,
): OfflineManifestPayload["manifests"] {
  return manifests.map((manifest) => ({
    ...manifest,
    divers: manifest.divers.map((diver) => {
      if (!diver.medicalAlert) return diver;
      const { release } = diver.medicalAlert;
      const saved = Object.hasOwn(words, diver.bookingId) ? words[diver.bookingId] : undefined;
      return {
        ...diver,
        medicalAlert: {
          ...(release ? { release } : {}),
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
        words[bookingId] = { text: medicalAlert.text, release: medicalAlert.textRelease ?? "" };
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
