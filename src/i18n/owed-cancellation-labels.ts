import {
  type CancelledBy,
  type OwedAfterCancelReason,
  owedAfterCancelIsADecision,
} from "@/lib/money/owed-after-cancel";
import type { StaffTranslator } from "./staff-messages";

/**
 * Money held on a seat that was cancelled; the diver is the row's subject. Says who cancelled,
 * and whether the money is owed back or a refund-or-keep decision. `when` is the trip's date.
 */
export function owedCancellationRefundDetailText(
  t: StaffTranslator,
  input: {
    amount: string | null;
    tripTitle: string;
    when: string;
    by: CancelledBy;
    reason: OwedAfterCancelReason;
  },
): string {
  const facts = {
    by: input.by,
    decide: owedAfterCancelIsADecision(input.reason) ? "yes" : "no",
    tripTitle: input.tripTitle,
    when: input.when,
  };
  return input.amount === null
    ? t("today.opsAlert.owedCancellationRefundDetailNoAmount", facts)
    : t("today.opsAlert.owedCancellationRefundDetail", { ...facts, amount: input.amount });
}
