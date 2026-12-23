"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ChoiceFieldset, ChoiceRow, controlClass, Field } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/** Return one rental set with one outcome. */
export function GearReturnPane({
  fields,
  action,
  returning,
  bench,
  children,
}: {
  fields: Record<string, string>;
  children?: ReactNode;
  bench: { units: { id: string; label: string; defaultChecked?: boolean }[] } | undefined;
  action: (formData: FormData) => Promise<void>;
  /** A rental set, or one unit off the boat (which has no fit answer). */
  returning: "set" | "unit";
}) {
  const [concernOpen, setConcernOpen] = useState(false);
  const noteRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  // Focus follows the act: into the note when the concern opens (its opener
  // is gone), back to the opener when it is cancelled. Skipped on first render.
  const opened = useRef(false);
  const t = useStaffTranslations();
  const labels =
    returning === "set"
      ? {
          allGood: t("gear.prep.returnAllGood"),
          fitAdjusted: t("gear.prep.returnFitAdjusted"),
          serviceConcern: t("gear.prep.returnServiceConcern"),
          noteLabel: t("gear.prep.returnNoteLabel"),
          notePlaceholder: t("gear.prep.returnNotePlaceholder"),
        }
      : {
          allGood: t("gear.prep.backUnit"),
          fitAdjusted: null,
          serviceConcern: t("gear.prep.backProblem"),
          noteLabel: t("gear.prep.backNoteLabel"),
          notePlaceholder: t("gear.prep.backNotePlaceholder"),
        };
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (concernOpen) {
      opened.current = true;
      noteRef.current?.focus();
    } else if (opened.current) {
      openerRef.current?.focus();
    }
  }, [concernOpen]);

  return (
    <form action={action} className="mt-2 flex flex-col gap-2">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      {concernOpen ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton
            name="outcome"
            value="all_good"
            formNoValidate
            pendingLabel={labels.allGood}
            className={buttonClass({ size: "sm" })}
          >
            {labels.allGood}
          </SubmitButton>
          {labels.fitAdjusted ? (
            <SubmitButton
              name="outcome"
              value="fit_adjusted"
              formNoValidate
              pendingLabel={labels.fitAdjusted}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {labels.fitAdjusted}
            </SubmitButton>
          ) : null}
          <button
            ref={openerRef}
            type="button"
            onClick={() => setConcernOpen(true)}
            className={buttonClass({ variant: "ghost", size: "sm" })}
          >
            {labels.serviceConcern}
          </button>
        </div>
      )}
      {concernOpen ? (
        <div className="flex flex-col gap-2">
          <Field label={labels.noteLabel}>
            <input
              ref={noteRef}
              name="note"
              required
              maxLength={400}
              placeholder={labels.notePlaceholder}
              className={controlClass}
            />
          </Field>
          {bench && bench.units.length > 0 ? (
            <ChoiceFieldset
              legend={t("gear.prep.returnPullToBench")}
              bodyClassName="flex flex-col gap-1"
            >
              {bench.units.map((unit) => (
                <ChoiceRow
                  key={unit.id}
                  type="checkbox"
                  name="pull"
                  value={unit.id}
                  defaultChecked={unit.defaultChecked ?? false}
                  className="text-sm"
                >
                  {unit.label}
                </ChoiceRow>
              ))}
            </ChoiceFieldset>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton
              name="outcome"
              value="service_concern"
              pendingLabel={labels.serviceConcern}
              className={buttonClass({ size: "sm" })}
            >
              {labels.serviceConcern}
            </SubmitButton>
            <button
              type="button"
              onClick={() => setConcernOpen(false)}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {t("gear.prep.returnCancelConcern")}
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
