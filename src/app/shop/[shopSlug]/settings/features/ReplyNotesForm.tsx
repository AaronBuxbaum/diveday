import { Field } from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ReplyNotesBox } from "./ReplyNotesBox";
import { REPLY_NOTES_DRAWN_FIELD, REPLY_NOTES_FIELD } from "./save-plan";

/** **What AI should know about the shop**: one box in the shop's own words. */
export function ReplyNotesForm({ notes, t }: { notes: string | null; t: StaffTranslator }) {
  return (
    <>
      <input type="hidden" name={REPLY_NOTES_DRAWN_FIELD} value="on" />
      <h3 className="text-sm font-semibold">{t("settings.main.features.replyNotes.heading")}</h3>
      <Field label={t("settings.main.features.replyNotes.label")} htmlFor="reply-notes-box">
        <ReplyNotesBox
          id="reply-notes-box"
          name={REPLY_NOTES_FIELD}
          defaultValue={notes ?? ""}
          placeholder={t("settings.main.features.replyNotes.placeholder")}
        />
      </Field>
    </>
  );
}
