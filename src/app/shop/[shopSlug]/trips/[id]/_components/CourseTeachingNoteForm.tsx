"use client";

import { useActionState, useEffect, useState } from "react";
import { undoAction } from "@/app/actions/undo";
import { SubmitButton } from "@/components/SubmitButton";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { Field, FieldActions, FormStatus, textareaClassFor } from "@/components/ui/form";
import type { CourseTeachingNoteResult } from "@/features/training/course-pulse";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { COURSE_TEACHING_NOTE_MAX } from "@/lib/training/course-pulse";

export function CourseTeachingNoteForm({
  note,
  tripId,
  action,
}: {
  note: string | null;
  tripId: string;
  action: (
    previous: CourseTeachingNoteResult | null,
    form: FormData,
  ) => Promise<CourseTeachingNoteResult>;
}) {
  const t = useStaffTranslations();
  const [undoRevision, setUndoRevision] = useState<number | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [result, submit] = useActionState(
    async (previous: CourseTeachingNoteResult | null, form: FormData) => {
      const next = await action(previous, form);
      if (next.ok) {
        setUndoRevision(next.deletedRevision ?? null);
        setUndoing(false);
      }
      return next;
    },
    null,
  );
  const [draft, setDraft] = useState(note ?? "");
  const [expected, setExpected] = useState(note);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (result?.ok) {
      setExpected(result.note);
      setDraft(result.note ?? "");
    }
  }, [result]);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (undoing && note) {
      setDraft(note);
      setExpected(note);
      setUndoRevision(null);
    }
  }, [note, undoing]);
  return (
    <>
      {undoRevision && !undoing ? (
        <UndoToast
          placement="inline"
          message={t("trips.coursePulse.deleted")}
          action={async (form) => {
            setUndoing(true);
            await undoAction(form);
          }}
          fields={{
            undo: "course-teaching-note",
            undoTrip: tripId,
            undoRevision: String(undoRevision),
          }}
          pendingLabel={t("words.busy.saving")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : null}
      <form action={submit} className="mt-4">
        <input type="hidden" name="expectedNote" value={expected ?? ""} />
        <Field
          label={t("trips.coursePulse.noteLabel")}
          description={t("trips.coursePulse.audience")}
          hint={t("trips.details.optionalHint")}
          htmlFor="course-teaching-note"
        >
          <textarea
            id="course-teaching-note"
            name="note"
            rows={3}
            maxLength={COURSE_TEACHING_NOTE_MAX}
            className={textareaClassFor(3)}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
        <FieldActions>
          <SubmitButton
            pendingLabel={t("words.busy.saving")}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("trips.coursePulse.save")}
          </SubmitButton>
          {expected ? (
            <SubmitButton
              name="intent"
              value="delete"
              pendingLabel={t("words.busy.saving")}
              className={buttonClass({ variant: "link", size: "sm" })}
            >
              {t("trips.coursePulse.delete")}
            </SubmitButton>
          ) : null}
        </FieldActions>
        <FormStatus tone={result?.ok ? "success" : "danger"}>
          {result
            ? result.ok
              ? result.note
                ? t("trips.coursePulse.saved")
                : null
              : t(`trips.coursePulse.errors.${result.reason}`)
            : null}
        </FormStatus>
      </form>
    </>
  );
}
