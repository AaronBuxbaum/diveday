import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ChoiceFieldset, ChoicePill } from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import { RowActionForm } from "./RowActionForm";

/**
 * This row's blockers as the reasons to turn its diver away, one required and a sole one
 * preselected, as the opened guest's sheet (its More menu), with "Never mind" beside the confirm.
 */
export function TurnAwayForm({
  action,
  bookingId,
  personName,
  reasons,
  t,
  dismiss,
}: {
  action: (formData: FormData) => Promise<void>;
  bookingId: string;
  personName: string;
  reasons: readonly TurnAwayReason[];
  t: StaffTranslator;
  /** "Never mind", beside the confirm as on every sheet of the opened guest. */
  dismiss?: ReactNode;
}) {
  const only = reasons.length === 1;
  return (
    <RowActionForm action={action} sendFailedLabel={t("checkIn.sendFailedButton")}>
      <input type="hidden" name="bookingId" value={bookingId} />
      <div className="flex flex-col gap-3">
        <ChoiceFieldset
          legend={t("checkIn.turnAway.legend")}
          required
          bodyClassName="flex flex-wrap gap-2"
        >
          {reasons.map((reason) => (
            <ChoicePill
              key={reason}
              type="radio"
              name="reason"
              value={reason}
              required
              defaultChecked={only}
            >
              {t(`checkIn.turnAway.reason.${reason}`)}
            </ChoicePill>
          ))}
        </ChoiceFieldset>
        <p className="text-sm">{t("checkIn.turnAway.consequence")}</p>
        <div className="flex flex-wrap gap-3">
          <SubmitButton
            pendingLabel={t("words.busy.recording")}
            ariaLabel={t("checkIn.turnAway.confirmAriaLabel", { name: personName })}
            observabilityAction="turn_away"
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("checkIn.turnAway.confirm")}
          </SubmitButton>
          {dismiss}
        </div>
      </div>
    </RowActionForm>
  );
}
