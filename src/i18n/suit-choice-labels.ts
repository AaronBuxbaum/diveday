import type { SuitChoice } from "@/lib/gear/rentals";
import { SUIT_CHOICE_TABLE } from "@/lib/gear/suit-choice-table";
import type { StaffTranslator } from "./staff-messages";

/** One answer to the staff fit editor's suit question (H-20260916-rental-fit-describe-shop). */
export function suitChoiceLabel(t: StaffTranslator, choice: SuitChoice): string {
  return t(SUIT_CHOICE_TABLE[choice].staffLabelKey);
}
