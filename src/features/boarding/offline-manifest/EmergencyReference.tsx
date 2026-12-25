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
  return <EmergencyReferenceCard {...card} t={t} statesMissingChannel={false} />;
}
