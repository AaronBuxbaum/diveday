import type { ComponentProps } from "react";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";

export function OfflineEmergencyReference({
  t,
  ...card
}: { t: OfflineManifestTranslator } & Pick<
  ComponentProps<typeof EmergencyReferenceCard>,
  "reference" | "className"
>) {
  return (
    <EmergencyReferenceCard
      {...card}
      copy={{
        heading: t("manifest.emergency.heading"),
        empty: t("manifest.emergency.empty"),
        vesselLabel: t("manifest.emergency.vesselLabel"),
        callSignLabel: t("manifest.emergency.callSignLabel"),
        mmsiLabel: t("manifest.emergency.mmsiLabel"),
        workingChannelLabel: t("manifest.emergency.workingChannelLabel"),
        distressChannel: t("manifest.emergency.distressChannel"),
        shoreContactLabel: t("manifest.emergency.shoreContactLabel"),
        planLabel: t("manifest.emergency.planLabel"),
      }}
    />
  );
}
