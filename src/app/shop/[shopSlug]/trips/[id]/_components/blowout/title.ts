import type { TripBlowoutRecord } from "@/db/trips/blowouts";
import type { StaffMessageKey } from "@/i18n/staff-messages";

/**
 * The page's heading, and its tab's title: the confirm before the call, then historical record
 * after it.
 */
export function blowoutTitleKey(blowout: TripBlowoutRecord | null): StaffMessageKey {
  if (!blowout) return "blowout.confirm.title";
  return blowout.cause === "run_ended" ? "blowout.record.titleRunEnded" : "blowout.record.title";
}
