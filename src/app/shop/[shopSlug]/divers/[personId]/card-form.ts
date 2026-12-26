import { z } from "zod";
import { formValue, readForm, text } from "@/features/platform/form-parse";
import { uuidParam } from "@/lib/platform/uuid";

/**
 * Every field the card forms post, each read as `FormData.get` read it: the
 * schemas above, and the review rules below, are what narrow them.
 */
export const cardForm = z.object({
  agency: formValue(),
  cardType: formValue(),
  certification: text(),
  certificationId: text(),
  firstName: formValue(),
  identifier: formValue(),
  intent: formValue(),
  lastName: formValue(),
  pageText: formValue(),
  refresh: formValue(),
  reviewedAt: formValue(),
  sightedAgency: formValue(),
  sightedIdentifier: formValue(),
  sightedLevel: formValue(),
  version: formValue(),
});

/**
 * The card a submit names, narrowed to something a `uuid` column can actually be compared against —
 * or `undefined`, which every caller below already handles as "no card named" and answers with its
 * own refusal.
 */
export function cardIdFromForm(formData: FormData): string | undefined {
  const fields = readForm(cardForm, formData);
  return uuidParam(fields.certificationId);
}
