import { applyFormFields } from "@/components/apply-form-fields";
import type { CallNoteReading } from "./call-note";

export async function fillCallFields(form: HTMLFormElement, fields: CallNoteReading["fields"]) {
  const { outcome, ...rest } = fields;
  if (outcome) applyFormFields(form, { outcome });
  // The outcome's fields mount on its render; fill them on the next frame.
  await new Promise((resolve) => setTimeout(resolve, 0));
  applyFormFields(form, rest);
}
