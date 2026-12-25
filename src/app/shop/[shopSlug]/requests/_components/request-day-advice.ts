import type { DateInterestRow } from "@/db/bookings/interest-dates";
import { adviseRequests, type DepartureShape } from "@/features/bookings/request-advisor";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { GroupedDateRequests } from "@/lib/bookings/date-requests";
import { type RequestAdviceLine, requestAdviceLines } from "./RequestDayGroup";

export type RequestDay = GroupedDateRequests<DateInterestRow>["groups"][number];

/** Each day with the planner's lines for it, left out where they repeat the day above's. */
export function adviseRequestDays(
  groups: readonly RequestDay[],
  shop: { crewScheduleEnabled: boolean; diversPerDivemaster: number },
  shape: DepartureShape,
  t: StaffTranslator,
): { group: RequestDay; advice: RequestAdviceLine[]; estimatedDivers: number }[] {
  const joined = (lines: readonly RequestAdviceLine[]) => lines.map((line) => line.text).join("§");
  return groups
    .map((group) => {
      const advice = adviseRequests(
        group.entries.map(({ request }) => ({
          id: request.id,
          divers: request.partySize,
          experienceLevel: request.experienceLevel,
          courseId: request.courseId,
        })),
        shape,
      );
      const lines = requestAdviceLines(
        // No divemaster count for a shop that keeps no crew schedule.
        shop.crewScheduleEnabled ? advice : { ...advice, suggestedDivemasters: 0 },
        shop.diversPerDivemaster,
        t,
      );
      return { group, lines, estimatedDivers: advice.estimatedDivers };
    })
    .map(({ group, lines, estimatedDivers }, index, days) => {
      // Repeated hull/crew advice adds nothing; capacity warnings stay on each date.
      const repeats =
        joined(lines) === joined(days[index - 1]?.lines ?? []) &&
        !lines.some((line) => line.tone === "warning");
      return { group, advice: repeats ? [] : lines, estimatedDivers };
    });
}
