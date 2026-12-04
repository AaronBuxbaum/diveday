import { nowDate } from "@/lib/clock";
import { loadReturningDiverRecord, type ReturningDiver } from "@/lib/returning-diver";

/** The remembered name and email alone, as a test reads them back. */
export function loadReturningDiver(shopSlug: string, now: Date = nowDate()): ReturningDiver | null {
  const record = loadReturningDiverRecord(shopSlug, now);
  return record ? { fullName: record.fullName, email: record.email } : null;
}
