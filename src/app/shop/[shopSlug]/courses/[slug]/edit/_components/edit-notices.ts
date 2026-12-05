import type { StaffTranslator } from "@/i18n/staff-messages";
import { MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION } from "@/lib/platform/storage/limits";
import {
  MAX_ELEARNING_CODE_LENGTH,
  MAX_ELEARNING_CODES_PER_PASTE,
} from "@/lib/training/course-codes";

/**
 * The course editor's `?notice=` and `?error=` sentences, keyed by the codes
 * `./actions.ts` redirects with. Read through `noticeFromParam`, never a bare
 * lookup: both params are attacker-supplied (src/lib/platform/staff-notices.ts).
 */
export function courseEditNotices(t: StaffTranslator) {
  // No `shown`/`hidden` entry: the visibility form below the save bar neither
  // redirects nor flashes a notice. The header's own line ("Live at …" /
  // "Hidden from divers") and the button's own word both flip on the same
  // render, so a banner repeating them would be a caption on a photograph of
  // itself (the copy-restraint skill, deletion 1).
  const messages: Record<string, string> = {
    saved: t("courses.edit.noticeSaved"),
    "template-updated": t("courses.edit.templateUpdates.updated"),
    "template-replaced": t("courses.edit.templateUpdates.replaced"),
  };
  const errors: Record<string, string> = {
    invalid: t("courses.edit.errorInvalid"),
    // The one refusal this page's own controls can produce. It is reachable
    // even with the visibility form unrendered, because the gate is the
    // closure's and a stale tab still holds a posting form.
    "not-authorized": t("courses.edit.errorNotAuthorized"),
    // Specific, because "something was invalid" on an eight-section form is a
    // scavenger hunt — and a half-filled pair is the one thing this editor
    // refuses that the writer cannot see from the boxes.
    "faq-incomplete": t("courses.edit.errorFaqIncomplete"),
    // The same for a learning material: a link with no name, or a link that
    // is not https (ADR 20261008-course-learning-materials).
    "materials-incomplete": t("courses.edit.errorMaterialsIncomplete"),
    "materials-link": t("courses.edit.errorMaterialsLink"),
    "codes-too-many": t("courses.edit.errorCodesTooMany", { max: MAX_ELEARNING_CODES_PER_PASTE }),
    "codes-too-long": t("courses.edit.errorCodesTooLong", { max: MAX_ELEARNING_CODE_LENGTH }),
    images: t("courses.edit.errorImages"),
    upload: t("courses.edit.errorUpload"),
    "too-many-photos": t("courses.edit.errorTooManyPhotos", {
      max: MAX_NEW_GALLERY_IMAGES_PER_SUBMISSION,
    }),
    // A half-edited depth marker. Refused at save rather than left to render
    // its own braces to a diver — see saveCourseContentAction.
    "depth-placeholder": t("courses.edit.errorDepthPlaceholder"),
    "template-update-unavailable": t("courses.edit.templateUpdates.unavailable"),
    // The summary's Spanish rides the one Save (visual review 2026-10-24,
    // A11), so its two refusals are the save's now, in the box's own words.
    "spanish-stale": t("deskAssists.translate.staleSave"),
    "spanish-refused": t("deskAssists.translate.error"),
  };
  return { messages, errors };
}

/**
 * The section a refused save sends the writer back to, from its `?field=`. The
 * save names a field, not always its section's id: the FAQ is posted as
 * `faqsJson`, and Included / Not included sit in what the fee covers. A closed
 * section it names opens, so the box to fix is in view.
 */
const FIELD_SECTION: Readonly<Record<string, string>> = {
  faqsJson: "faq",
  includes: "fee-covers",
  excludes: "fee-covers",
  newElearningCodes: "elearning-codes",
};

export function refusedSectionId(error?: string, field?: string): string | undefined {
  return error && field ? (FIELD_SECTION[field] ?? field) : undefined;
}
