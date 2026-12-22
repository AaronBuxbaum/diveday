import type { StaffGapCode } from "@/features/crew-and-boats/staffing-week";
import type { StaffMessageKey } from "@/i18n/staff-messages";

/** The staffing week's word for each crew gap, at chip length. */
export const STAFF_GAP_KEYS = {
  // One vocabulary, not two: every word here already belongs to a surface that can fix the gap —
  // Today's chip labels for the shop's own target, the trip pulse's for the agency training ratio.
  // The staffing week owns no crew vocabulary of its own (ADR
  // 20260806-staffing-is-the-shift-roster).
  no_instructor: "trips.pulse.needsInstructor",
  over_ratio: "trips.pulse.overRatio",
  over_intro_ratio: "trips.pulse.overIntroRatio",
  over_ratio_instructor: "trips.pulse.overRatioInstructor",
  uncrewed_course: "today.actionKind.uncrewed_course",
  uncrewed_departure: "today.actionKind.uncrewed_departure",
  cover_needed: "today.actionKind.cover_needed",
  crew_below_target: "today.actionKind.crew_below_target",
} as const satisfies Record<StaffGapCode, StaffMessageKey>;
