import type { StaffTranslator } from "@/i18n/staff-messages";
import type { BoatWorkItem } from "./rules";

export function boatWorkText(t: StaffTranslator, item: BoatWorkItem): string {
  if (item.sizes) {
    // Two jobs on one line, each said only when it has someone in it.
    return [
      item.sizes.missing > 0
        ? t("shared.boatWork.missing_sizes", { count: item.sizes.missing })
        : null,
      item.sizes.unasked > 0
        ? t("shared.boatWork.kitUnasked", { count: item.sizes.unasked })
        : null,
    ]
      .filter((part) => part !== null)
      .join(" · ");
  }
  return t(`shared.boatWork.${item.code}`, { count: item.count });
}

/** Preserve each message's fragment or complete-sentence punctuation on Today. */
export function boatWorkSentence(t: StaffTranslator, item: BoatWorkItem): string {
  return t("today.detail.boatWork", { work: boatWorkText(t, item) });
}
