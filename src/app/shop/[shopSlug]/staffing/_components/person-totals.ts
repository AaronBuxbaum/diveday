import { personWeekTotals, type StaffWeek } from "@/features/crew-and-boats/staffing-week";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** **"6 days · 8 boats · 34 h" under a name**, or nothing for a week with no work. */
export function personTotalsLine(
  person: StaffWeek["people"][number],
  t: StaffTranslator,
): string | undefined {
  const totals = personWeekTotals(person);
  if (totals.days === 0) return undefined;
  return t("staffing.week.personTotals", {
    days: totals.days,
    boats: totals.boats,
    hours: Math.round(totals.minutes / 60),
  });
}
