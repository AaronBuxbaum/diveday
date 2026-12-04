import type { StaffTranslator } from "./staff-messages";

/** Money owed back to a diver who canceled their own seat; the diver is the row's subject. */
export function owedCancellationRefundDetailText(
  t: StaffTranslator,
  input: { amount: string | null; tripTitle: string; when: string },
): string {
  return input.amount === null
    ? t("today.opsAlert.owedCancellationRefundDetailNoAmount", {
        tripTitle: input.tripTitle,
        when: input.when,
      })
    : t("today.opsAlert.owedCancellationRefundDetail", {
        amount: input.amount,
        tripTitle: input.tripTitle,
        when: input.when,
      });
}
