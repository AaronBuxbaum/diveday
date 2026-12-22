import type { StaffTranslator } from "@/i18n/staff-messages";
import type { GapWords } from "./StaffingWeek";

/** The staffing week's word for each crew gap, at chip length. */
export function staffingGapWords(t: StaffTranslator): GapWords {
  // One vocabulary, not two: every word here already belongs to a surface that can fix the gap —
  // Today's chip labels for the shop's own target, the trip pulse's for the agency training ratio.
  // The staffing week owns no crew vocabulary of its own (ADR
  // 20260806-staffing-is-the-shift-roster).
  return {
    no_instructor: t("trips.pulse.needsInstructor"),
    over_ratio: t("trips.pulse.overRatio"),
    over_intro_ratio: t("trips.pulse.overIntroRatio"),
    over_ratio_instructor: t("trips.pulse.overRatioInstructor"),
    uncrewed_course: t("today.actionKind.uncrewed_course"),
    uncrewed_departure: t("today.actionKind.uncrewed_departure"),
    cover_needed: t("today.actionKind.cover_needed"),
    crew_below_target: t("today.actionKind.crew_below_target"),
  };
}
