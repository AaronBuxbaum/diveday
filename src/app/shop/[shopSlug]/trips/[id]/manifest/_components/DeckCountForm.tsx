"use client";

import { useId } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import type { DeckCountResult } from "../deck-count-action";
import { useCountedAction } from "./use-counted-action";

export type DeckCountAction = (
  prev: DeckCountResult,
  formData: FormData,
) => Promise<DeckCountResult>;

export type DeckCountCopy = {
  // copy-type-ok: there when the rule was set
  label: string;
  // copy-type-ok: there when the rule was set
  save: string;
  // copy-type-ok: there when the rule was set
  saving: string;
  // copy-type-ok: there when the rule was set
  invalid: string;
  // copy-type-ok: there when the rule was set
  error: string;
};

/**
 * **The count on deck**: one number box and one save, for the heads the captain counted at this
 * checkpoint. Saving records it and the manifest compares; nothing here gates the roll call.
 */
export function DeckCountForm({
  action,
  counted,
  max,
  copy,
}: {
  action: DeckCountAction;
  /** The newest count at this checkpoint, prefilled so a recount starts from it. */
  counted: number | null;
  /** The largest count the server takes (`DECK_COUNT_MAX`). */
  max: number;
  copy: DeckCountCopy;
}) {
  const { result, formAction, isPending, attempts } = useCountedAction(action, null);
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const invalid = result !== null && !result.ok && result.reason === "invalid";
  return (
    <form action={formAction} className="flex flex-col gap-2 px-4 py-3">
      <label htmlFor={fieldId} className="text-sm font-medium">
        {copy.label}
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
          {isPending ? copy.saving : copy.save}
        </button>
      </div>
      {invalid ? (
        <p id={errorId} className="text-sm text-danger">
          {copy.invalid}
        </p>
      ) : null}
      {result && !result.ok && result.reason === "error" ? (
        <ErrorToast key={attempts} message={copy.error} />
      ) : null}
    </form>
  );
}
