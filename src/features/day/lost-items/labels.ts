import type { StaffTranslator } from "@/i18n/staff-messages";

/** The crew's descriptions carry commas, so several are set apart with a middle dot. */
export function foundItemsText(t: StaffTranslator, descriptions: readonly string[]): string {
  return t("desk.lostFound.waiting", { items: descriptions.join(" · ") });
}
