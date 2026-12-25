"use client";

import type { ComponentProps } from "react";
import { OfflineManifestManager } from "@/features/boarding/on-this-phone";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

export function OnThisPhoneCard(props: Omit<ComponentProps<typeof OfflineManifestManager>, "t">) {
  return <OfflineManifestManager {...props} t={useStaffTranslations()} />;
}
