"use client";

import type { ComponentProps } from "react";
import { MedicalAlertReveal } from "@/features/boarding/medical-alert-reveal";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

export function MedicalAlertReader(props: Omit<ComponentProps<typeof MedicalAlertReveal>, "t">) {
  return <MedicalAlertReveal {...props} t={useStaffTranslations()} />;
}
