import type { TripCatchUp } from "@/db/trips/trip-read-marks";
import { catchUpSentences } from "@/i18n/activity-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { groupCatchUp } from "@/lib/day/catch-up";
import { formatTime } from "@/lib/time/format";

/** The emergency reference card's words — one copy for all three places it renders. */
export function emergencyReferenceCopy(t: StaffTranslator) {
  return {
    heading: t("manifest.emergency.heading"),
    empty: t("manifest.emergency.empty"),
    vesselLabel: t("manifest.emergency.vesselLabel"),
    callSignLabel: t("manifest.emergency.callSignLabel"),
    mmsiLabel: t("manifest.emergency.mmsiLabel"),
    workingChannelLabel: t("manifest.emergency.workingChannelLabel"),
    workingChannelNotRecorded: t("manifest.emergency.workingChannelNotRecorded"),
    distressChannel: t("manifest.emergency.distressChannel"),
    shoreContactLabel: t("manifest.emergency.shoreContactLabel"),
    planLabel: t("manifest.emergency.planLabel"),
  };
}

/**
 * The catch-up strip's words, or nothing for somebody who has never worked
 * this departure — there is nothing for a catch-up to be "since".
 */
export function catchUpStripView(
  catchUp: TripCatchUp,
  locale: string,
  timeZone: string,
  t: StaffTranslator,
) {
  if (!catchUp.mark) return null;
  return {
    label: t("manifest.catchUp.label", {
      time: formatTime(catchUp.mark.at, locale, timeZone),
    }),
    // One sentence per kind of desk act, in `CATCH_UP_KINDS` order rather
    // than the order the desk happened to work. Composed here because the
    // names are joined by `Intl.ListFormat` in the reader's own locale.
    sentences: catchUpSentences(t, locale, groupCatchUp(catchUp.events)),
    dismissLabel: t("manifest.catchUp.dismiss"),
  };
}
