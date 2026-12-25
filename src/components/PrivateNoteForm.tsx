import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { Field, type TextareaRows, textareaClassFor } from "@/components/ui/form";
import type { StaffMessages, StaffTranslator } from "@/i18n/staff-messages";

export type PrivateNoteAction = (formData: FormData) => void | Promise<void>;

type NoteMessages = StaffMessages["divers"]["notes"];
export type PrivateNoteFormCopy = Pick<NoteMessages, "addLabel" | "add"> &
  Partial<Pick<NoteMessages, "placeholder">>;

/**
 * The one staff-only note input used by the diver record, Divers roster, and
 * live manifest. The action decides the note's existing domain scope
 * (person-scoped or booking-scoped); the form deliberately does not create a
 * third client-side note path.
 *
 * `resetKey` remounts the uncontrolled textarea after a successful server
 * action, so the text that just landed cannot be submitted a second time.
 */
export function PrivateNoteForm({
  action,
  hiddenFields,
  resetKey,
  copy,
  t,
  rows = 3,
}: {
  action: PrivateNoteAction;
  hiddenFields?: Readonly<Record<string, string>>;
  resetKey?: string | number;
  copy: PrivateNoteFormCopy;
  t: StaffTranslator;
  /** The box's fewest lines; it grows past them with its text. */
  rows?: TextareaRows;
}) {
  return (
    <form key={resetKey} action={action} className="grid gap-3">
      {Object.entries(hiddenFields ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {/* One field, so the asterisk would distinguish nothing; on the person
          sheet it read as "a note is required". The textarea stays `required`: an empty note is not a note. */}
      <Field label={copy.addLabel} markRequired={false}>
        <textarea
          name="note"
          required
          maxLength={1_000}
          rows={rows}
          placeholder={copy.placeholder}
          className={textareaClassFor(rows)}
        />
      </Field>
      <SubmitButton
        pendingLabel={t("words.busy.adding")}
        className={buttonClass({
          variant: "secondary",
          size: "sm",
          className: "justify-self-start",
        })}
      >
        {copy.add}
      </SubmitButton>
    </form>
  );
}
