import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import type { SiteSaveRefusal } from "./SiteFormShell";

/**
 * The words for every refusal a site briefing can come back with — the one place
 * `src/features/sites/dive-sites/rules.ts`'s codes become sentences, for both the create and the
 * edit form.
 */
export function siteFormErrorMessages(
  t: StaffTranslator,
  invalidKey: StaffMessageKey,
): Record<SiteSaveRefusal, string> {
  return {
    invalid: t(invalidKey),
    coordinatesIncomplete: t("diveSites.form.errorCoordinates"),
    tideStationInvalid: t("diveSites.form.errorTideStation"),
    depthTooDeep: t("diveSites.form.errorDepth"),
    depthRangeInvalid: t("diveSites.form.errorDepthRange"),
    images: t("diveSites.form.errorImages"),
    imagesUnconfigured: t("diveSites.form.errorImagesUnconfigured"),
    nameTaken: t("diveSites.form.errorNameTaken"),
    planningNoteTooLong: t("diveSites.form.errorPlanningNote"),
    conflict: t("diveSites.form.errorConflict"),
    spanishStale: t("deskAssists.translate.staleSave"),
    spanishRefused: t("deskAssists.translate.error"),
  };
}
