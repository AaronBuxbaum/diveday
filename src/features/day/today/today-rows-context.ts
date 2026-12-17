import type { HorizonReadinessEvidence } from "@/features/boarding/blockers";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { TodayWave } from "./today-reader";

/** What the row builders read, gathered once by `getTodayWork` after its wave. No builder reads the database. */
export type TodayRowsContext = {
  wave: TodayWave;
  inWindow: HorizonReadinessEvidence["trips"];
  readinessByTrip: HorizonReadinessEvidence["readinessByTrip"];
  todayTrips: HorizonReadinessEvidence["trips"];
  todayLocal: string;
  shopSlug: string;
  timeZone: string;
  locale: string;
  t: StaffTranslator;
  now: Date;
  diversPerDivemaster: number | null;
  helpRequestsByTrip: Map<string, TodayWave["helpRequests"]>;
};
