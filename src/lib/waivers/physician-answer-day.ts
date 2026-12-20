import type { WaiverRecord } from "@/db/schema";
import {
  type CalendarDate,
  calendarDateInTimezone,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";

export function physicianEvaluationDay(
  record: Pick<WaiverRecord, "medicalClearanceEvaluatedOn">,
): CalendarDate | null {
  return isValidCalendarDate(record.medicalClearanceEvaluatedOn ?? "")
    ? (record.medicalClearanceEvaluatedOn ?? null)
    : null;
}

export function physicianAnswerDay(
  answer: { at: Date; evaluatedOn?: CalendarDate | null },
  timeZone: string,
): CalendarDate {
  return answer.evaluatedOn ?? calendarDateInTimezone(answer.at, timeZone);
}
