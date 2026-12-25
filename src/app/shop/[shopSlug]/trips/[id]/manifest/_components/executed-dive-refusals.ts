import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { ExecutedDiveResult } from "../actions";

/** One sentence per refusal `saveExecutedDiveAction` can return. */
export const EXECUTED_DIVE_REFUSAL_KEYS = {
  times_transposed: "manifest.executedDive.refusal.timesTransposed",
  depth_out_of_range: "manifest.executedDive.refusal.depthOutOfRange",
  dive_number_out_of_range: "manifest.executedDive.refusal.diveNumberOutOfRange",
  unknown_site: "manifest.executedDive.refusal.unknownSite",
  unknown_trip: "manifest.executedDive.refusal.unknownTrip",
  unknown_recorder: "manifest.executedDive.refusal.unknownRecorder",
  invalid_time: "manifest.executedDive.refusal.invalidTime",
  invalid: "manifest.executedDive.refusal.invalid",
  wrong_dive: "manifest.executedDive.refusal.wrongDive",
  plan_change_note_without_reason: "manifest.executedDive.refusal.planChangeNoteWithoutReason",
  plan_change_note_too_long: "manifest.executedDive.refusal.planChangeNoteTooLong",
} as const satisfies Record<
  Extract<ExecutedDiveResult, { status: "error" }>["reason"],
  StaffMessageKey
>;
