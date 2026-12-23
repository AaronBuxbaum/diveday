import { isRecord } from "@/lib/platform/unknown-value";
import type { CourseFaq, CourseScheduleDay } from "@/lib/training/courses";

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || isText(value);
}

export function isScheduleDay(value: unknown): value is CourseScheduleDay {
  return (
    isRecord(value) &&
    isText(value.title) &&
    isOptionalText(value.startTime) &&
    isOptionalText(value.endTime) &&
    isOptionalText(value.timeNote) &&
    isOptionalText(value.meetingPlace) &&
    Array.isArray(value.items) &&
    value.items.every(isText)
  );
}

export function isFaq(value: unknown): value is CourseFaq {
  return isRecord(value) && isText(value.question) && isText(value.answer);
}

export function isMaterial(value: unknown): value is { name: string; url?: string; note?: string } {
  return (
    isRecord(value) && isText(value.name) && isOptionalText(value.url) && isOptionalText(value.note)
  );
}
