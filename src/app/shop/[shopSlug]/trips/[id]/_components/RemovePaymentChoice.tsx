import { ChoiceFieldset, ChoiceRow } from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { RemoveConfirm } from "./roster-seat";

/** Refund or keep, on a diver removed past the cancellation window; refund unless they say. */
export function RemovePaymentChoice({
  choice,
  t,
}: {
  choice: NonNullable<RemoveConfirm["choice"]>;
  t: StaffTranslator;
}) {
  return (
    <ChoiceFieldset legend={t("trips.roster.removeConfirm.choiceLegend")}>
      <ChoiceRow type="radio" name="afterDeadline" value="refund" defaultChecked>
        {choice.refund}
      </ChoiceRow>
      <ChoiceRow type="radio" name="afterDeadline" value="keep">
        {choice.keep}
      </ChoiceRow>
    </ChoiceFieldset>
  );
}
