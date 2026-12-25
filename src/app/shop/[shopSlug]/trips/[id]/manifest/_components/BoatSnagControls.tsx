"use client";

import { useId } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { SummaryCaret } from "@/components/ui/disclosure";
import { controlClass, textareaClassFor } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { SNAG_NOTE_MAX } from "@/lib/boarding/pre-departure-check";
import type { SnagResult } from "../actions";
import { useCountedAction } from "./use-counted-action";

export type SnagAction = (prev: SnagResult, formData: FormData) => Promise<SnagResult>;

/** One snag as the checklist draws it, every sentence composed server-side. */
export type SnagViewItem = {
  id: string;
  /** "Radio check: VHF crackles on 16", for a snag carried from another departure. */
  line: string;
  /** The note alone, under the line this crew wrote it against. */
  note: string;
  /** "Noted by Sal Moretti, Thu, Oct 15, 5:16 AM EDT". */
  notedBy: string;
  /** "Ana Ruiz found it still there, …", when a later crew looked. */
  stillThere?: string;
  /** The whole printed line, for the sheet the boat carries. */
  printLine: string;
};

/**
 * **Fixed** and, for a snag another crew handed on, **Still there**: one form,
 * the answer is the button pressed. A refusal says "try again" beside it.
 */
export function SnagAnswer({
  snagId,
  action,
  offerStillThere,
}: {
  snagId: string;
  action: SnagAction;
  offerStillThere: boolean;
}) {
  const { result, formAction, isPending, attempts } = useCountedAction(action, null);
  const t = useStaffTranslations();
  return (
    <form action={formAction} className="mt-2 flex flex-wrap items-center gap-2">
      <input type="hidden" name="snagId" value={snagId} />
      <button
        type="submit"
        name="answer"
        value="fixed"
        disabled={isPending}
        aria-busy={isPending}
        className={buttonClass({ variant: "secondary", size: "sm" })}
      >
        {isPending ? t("words.busy.saving") : t("trips.preDepartureCheck.snagFixed")}
      </button>
      {offerStillThere ? (
        <button
          type="submit"
          name="answer"
          value="still_there"
          disabled={isPending}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {t("trips.preDepartureCheck.snagStillThere")}
        </button>
      ) : null}
      {result && !result.ok ? (
        <ErrorToast key={attempts} message={t("trips.preDepartureCheck.errorRefusal")} />
      ) : null}
    </form>
  );
}

/**
 * **Note a problem**, once for the whole list: a fold with an item picker ("Which item?"), one box
 * ("What's wrong?") and a save. A note informs the next crew and holds nothing
 * (H-20261025-shop-authored-pre-departure).
 */
export function SnagNoteForm({
  items,
  action,
}: {
  /** The list's lines, in their order: the note is written against one. */
  items: readonly { id: string; label: string }[];
  action: SnagAction;
}) {
  const { result, formAction, isPending, attempts } = useCountedAction(action, null);
  const t = useStaffTranslations();
  const fieldId = useId();
  const itemFieldId = `${fieldId}-item`;
  const errorId = `${fieldId}-error`;
  const refused = result !== null && !result.ok;
  return (
    <details className="group/snag px-4 py-3">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
        <SummaryCaret className="group-open/snag:rotate-90" />
        {t("trips.preDepartureCheck.noteProblem")}
      </summary>
      <form
        key={result?.ok ? "saved" : "draft"}
        action={formAction}
        className="mt-1 flex flex-col gap-2"
      >
        <label htmlFor={itemFieldId} className="text-sm font-medium">
          {t("trips.preDepartureCheck.noteItemLabel")}
        </label>
        <Select
          id={itemFieldId}
          name="checklistItemId"
          required
          // **No line is picked for the crew** (layer 4 review, dde-a F3): a
          // note saved without touching the picker would land on whichever
          // line came first and misinform the next crew. The empty choice is
          // refused by `required`, and the server refuses an empty id too.
          defaultValue=""
          className={controlClass}
        >
          <option value="" disabled>
            {t("trips.preDepartureCheck.noteItemPlaceholder")}
          </option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </Select>
        <label htmlFor={fieldId} className="text-sm font-medium">
          {t("trips.preDepartureCheck.noteLabel")}
        </label>
        <textarea
          id={fieldId}
          name="note"
          required
          maxLength={SNAG_NOTE_MAX}
          aria-invalid={refused && result?.reason === "note_invalid" ? true : undefined}
          aria-describedby={refused ? errorId : undefined}
          rows={2}
          className={textareaClassFor(2)}
        />
        {refused ? (
          <ErrorToast
            key={attempts}
            message={
              result.reason === "note_invalid"
                ? t("trips.preDepartureCheck.noteRefused")
                : t("trips.preDepartureCheck.errorRefusal")
            }
          />
        ) : null}
        <div>
          <button
            type="submit"
            disabled={isPending}
            aria-busy={isPending}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {isPending ? t("words.busy.saving") : t("trips.preDepartureCheck.noteSave")}
          </button>
        </div>
      </form>
    </details>
  );
}
