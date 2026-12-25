"use client";

import type { ComponentProps } from "react";
import { OnThisPhoneChip } from "@/features/boarding/on-this-phone-chip";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

export function PhoneCopyChipWords(props: Omit<ComponentProps<typeof OnThisPhoneChip>, "t">) {
  return <OnThisPhoneChip {...props} t={useStaffTranslations()} />;
}
