import { KeepTypedOnRefusal } from "@/components/KeepTypedOnRefusal";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import {
  controlClass,
  DateField,
  Field,
  FieldActions,
  FieldGrid,
  FormStatus,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { NoticeTone } from "@/components/ui/tone";
import { gearItemKindLabel } from "@/i18n/gear-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { GEAR_KIND_ORDER } from "@/lib/gear/gear";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import { createGearItemAction } from "../actions";

/** The register's "Add a unit" form, inside its disclosure. */
export function AddUnitForm({
  t,
  keptScope,
  refused,
  labelError,
  purchasedOnError,
  status,
  focusKey,
}: {
  t: StaffTranslator;
  /** `keptTypedScope`: this shop and this staffer. */
  keptScope: string;
  refused: boolean;
  labelError: string | undefined;
  purchasedOnError: string | undefined;
  /** The add form's own notice; `text` is null when a field already says it. */
  status: { tone: NoticeTone; text: string | null } | undefined;
  /** Changes with each notice so a repeated refusal re-fires the focus. */
  focusKey: string | undefined;
}) {
  return (
    // The dialog pads it already; a second inset and rule here shrank every
    // field by 40px and pushed "Add to the register" past the dialog's foot
    // on a phone (`gear-duplicate-tag-refusal`).
    <div>
      <FieldGrid as="form" action={createGearItemAction} columns={2}>
        <KeepTypedOnRefusal form="gear-add-unit" scope={keptScope} restore={refused} />
        <Field label={t("gear.form.kind")}>
          <Select name="kind" className={controlClass} defaultValue="bcd">
            {GEAR_KIND_ORDER.map((option) => (
              <option key={option} value={option}>
                {gearItemKindLabel(t, option)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("gear.form.label")} hint={t("gear.form.labelHint")} error={labelError}>
          <input
            name="label"
            required
            maxLength={80}
            placeholder={t("gear.form.labelPlaceholder")}
            className={controlClass}
          />
        </Field>
        <Field label={t("gear.form.size")} hint={t("gear.form.optionalHint")}>
          <input
            name="size"
            maxLength={RENTAL_FIT_TEXT_LIMITS.size}
            placeholder={t("gear.form.sizePlaceholder")}
            className={controlClass}
          />
        </Field>
        <Field label={t("gear.form.serialNumber")} hint={t("gear.form.optionalHint")}>
          <input name="serialNumber" maxLength={80} className={controlClass} />
        </Field>
        <Field label={t("gear.form.brandModel")} hint={t("gear.form.optionalHint")}>
          <input
            name="brandModel"
            maxLength={120}
            placeholder={t("gear.form.brandModelPlaceholder")}
            className={controlClass}
          />
        </Field>
        <Field
          label={t("gear.form.purchasedOn")}
          hint={t("gear.form.optionalHint")}
          error={purchasedOnError}
        >
          <DateField name="purchasedOn" />
        </Field>
        <FieldActions>
          <SubmitButton pendingLabel={t("words.busy.adding")} className={buttonClass()}>
            {t("gear.addUnit.submit")}
          </SubmitButton>
          <FormStatus tone={status?.tone}>{status?.text ?? null}</FormStatus>
        </FieldActions>
      </FieldGrid>
      <FieldErrorFocus key={focusKey} scope="add-unit" />
    </div>
  );
}
