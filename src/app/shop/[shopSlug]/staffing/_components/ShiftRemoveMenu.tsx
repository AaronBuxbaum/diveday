import { RowMenu } from "@/components/RowMenu";
import { SubmitButton } from "@/components/SubmitButton";
import { menuRowClass } from "@/components/ui/menu";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * A phone shift's Remove, in the shift's own "⋯" (visual review A40), not a
 * column of Remove buttons down the phone's right edge.
 */
export function ShiftRemoveMenu({
  label,
  shiftId,
  t,
  action,
}: {
  /** Names the shift: whose, which day. */
  label: string;
  shiftId: string;
  t: StaffTranslator;
  action: (formData: FormData) => void;
}) {
  return (
    <RowMenu label={label}>
      <form action={action}>
        <input type="hidden" name="shiftId" value={shiftId} />
        <SubmitButton
          pendingLabel={t("words.busy.removing")}
          className={menuRowClass("danger", { gutter: false })}
        >
          {t("staffing.working.remove")}
        </SubmitButton>
      </form>
    </RowMenu>
  );
}
