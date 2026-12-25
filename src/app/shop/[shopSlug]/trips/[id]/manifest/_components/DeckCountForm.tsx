"use client";

import { useId } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { DeckCountResult } from "../deck-count-action";
import { useCountedAction } from "./use-counted-action";

export type DeckCountAction = (
  prev: DeckCountResult,
  formData: FormData,
) => Promise<DeckCountResult>;

/**
 * **The count on deck**: one number box and one save, for the heads the captain counted at this
 * checkpoint. Saving records it and the manifest compares; nothing here gates the roll call.
 */
export function DeckCountForm({
  action,
  counted,
  max,
}: {
  action: DeckCountAction;
  /** The newest count at this checkpoint, prefilled so a recount starts from it. */
  counted: number | null;
  /** The largest count the server takes (`DECK_COUNT_MAX`). */
  max: number;
}) {
  const { result, formAction, isPending, attempts } = useCountedAction(action, null);
  const t = useStaffTranslations();
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const invalid = result !== null && !result.ok && result.reason === "invalid";
  return (
    <form action={formAction} className="flex flex-col gap-2 px-4 py-3">
      <label htmlFor={fieldId} className="text-sm font-medium">
        {t("manifest.deckCount.label")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={fieldId}
          name="counted"
          type="number"
          inputMode="numeric"
          min={0}
          max={max}
          step={1}
          required
          defaultValue={counted ?? ""}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          className={`${controlClass} w-28 tabular-nums`}
        />
        <button
          type="submit"
          disabled={isPending}
          aria-busy={isPending}
          className={buttonClass({ variant: "secondary", className: "min-h-11" })}
        >
          {isPending ? t("words.busy.saving") : t("manifest.deckCount.save")}
        </button>
      </div>
      {invalid ? (
        <p id={errorId} className="text-sm text-danger">
          {t("manifest.deckCount.invalid")}
        </p>
      ) : null}
      {result && !result.ok && result.reason === "error" ? (
        <ErrorToast key={attempts} message={t("manifest.deckCount.error")} />
      ) : null}
    </form>
  );
}
