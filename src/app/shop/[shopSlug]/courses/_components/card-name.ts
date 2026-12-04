import type { CardWhat } from "@/features/certifications/agency-processing";
import { CERTIFICATION_LEVEL_KEYS, SPECIALTY_KEYS } from "@/i18n/readiness-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** A processed or pending card's name: its level, specialty or Enriched Air. */
export function cardName(what: CardWhat, t: StaffTranslator): string {
  if (what.kind === "level") return t(CERTIFICATION_LEVEL_KEYS[what.level]);
  if (what.kind === "specialty") return t(SPECIALTY_KEYS[what.specialty]);
  return t("shared.certificationSummary.nitrox");
}
