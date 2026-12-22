"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { Field, FieldActions, textareaClassFor } from "@/components/ui/form";
import { Dialog } from "@/components/ui/layer";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/**
 * Pulling a unit for service is its own button, and its note field ("Why it's coming off the wall")
 * shows only in the dialog it opens.
 */
export function PullForServiceButton({
  gearItemId,
  action,
}: {
  gearItemId: string;
  action: (formData: FormData) => void | Promise<void>;
}) {
  const t = useStaffTranslations();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={buttonClass({ variant: "secondary" })}
      >
        {t("gear.unit.status.pull")}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("gear.unit.status.pull")}>
        <form action={action} className="grid gap-4">
          <input type="hidden" name="gearItemId" value={gearItemId} />
          <input type="hidden" name="status" value="needs_service" />
          <Field label={t("gear.unit.status.pullNote")} hint={t("gear.form.optionalHint")}>
            <textarea
              name="serviceNote"
              maxLength={300}
              rows={3}
              placeholder={t("gear.unit.status.pullNotePlaceholder")}
              className={textareaClassFor(3)}
            />
          </Field>
          <FieldActions>
            <SubmitButton pendingLabel={t("gear.unit.status.pulling")} className={buttonClass()}>
              {t("gear.unit.status.pull")}
            </SubmitButton>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className={buttonClass({ variant: "ghost" })}
            >
              {t("words.dismiss.neverMind")}
            </button>
          </FieldActions>
        </form>
      </Dialog>
    </>
  );
}
