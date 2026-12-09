import { HapticsToggle } from "@/components/HapticsToggle";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { PhoneAlerts } from "../../../../_components/PhoneAlerts";
import { MedicalAlertOfflineSave } from "./MedicalAlertOfflineSave";

/**
 * **What this phone does**, inside the offline copy's disclosure: carry the
 * medical alerts' words for a reader allowed them (H-20261023-medical-alert-for-the amendment), wake for
 * a refresh, and buzz. Per-device, not facts about the departure.
 */
export function ManifestDeviceSettings({
  tripId,
  t,
  reader,
}: {
  tripId: string;
  t: StaffTranslator;
  /** `readManifestPage`'s reader: whether to offer the medical alerts' explicit save. */
  reader?: { mayCarryMedicalAlertsOffline?: boolean };
}) {
  return (
    <div className="grid gap-5">
      {reader?.mayCarryMedicalAlertsOffline ? (
        <MedicalAlertOfflineSave
          tripId={tripId}
          copy={{
            heading: t("manifest.medicalAlertSaveHeading"),
            body: t("manifest.medicalAlertSaveBody"),
            button: t("manifest.medicalAlertSaveButton"),
            saving: t("manifest.medicalAlertSaving"),
            done: t.raw("manifest.medicalAlertSaveDone"),
            noCopy: t("manifest.medicalAlertSaveNoCopy"),
            failed: t("manifest.medicalAlertSaveFailed"),
          }}
        />
      ) : null}
      {/* Push is an optional device capability. The empty guard keeps a
        browser without notification support from leaving a blank inset
        behind while the device settings below keep their place. */}
      <div className="rounded-inset bg-surface-sunken/70 p-4 empty:hidden">
        <PhoneAlerts t={t} />
      </div>

      {/* A *this device* preference, not a checkpoint destination. It
        renders nothing on a phone with no vibration motor — which is
        every iPhone (src/components/haptics.ts) — and the empty guard
        keeps that from leaving a blank cell behind. */}
      <div className="grid gap-3 empty:hidden sm:grid-cols-2">
        <HapticsToggle
          copy={{ label: t("shared.haptics.toggleLabel") }}
          className="h-full w-full justify-start"
        />
      </div>
    </div>
  );
}
