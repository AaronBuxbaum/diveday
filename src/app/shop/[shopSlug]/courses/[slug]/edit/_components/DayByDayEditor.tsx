"use client";

import { useState } from "react";
import { repeatingItemAddClass } from "@/components/editor/RepeatingItemCard";
import { byPlace } from "@/components/ui/by-place";
import { TapButton } from "@/components/ui/TapButton";
import { useDraftRows } from "@/components/use-draft-rows";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_SCHEDULE_DAYS } from "@/lib/training/course-limits";
import type { CourseScheduleDay } from "@/lib/training/courses";
import { draftFieldValue } from "./course-draft";
import { isScheduleDay } from "./draft-guards";
import { ScheduleDayCard } from "./ScheduleDayCard";

const postedDays = (days: readonly CourseScheduleDay[]) => JSON.stringify(days);

/**
 * Real per-day controls instead of one textarea round-tripped through an implicit "Day 1 —
 * 8:15am–5:30pm" formatting convention.
 */
export function DayByDayEditor({
  initialDays,
  storageKey,
}: {
  initialDays: CourseScheduleDay[];
  /** The unsaved-work draft these rows are part of; see `draftFieldValue`. */
  storageKey: string;
}) {
  const t = useStaffTranslations();
  const [days, setDays] = useState<CourseScheduleDay[]>(initialDays);

  const hidden = useDraftRows({
    storageKey,
    stored: initialDays,
    readDraft: (key) => draftFieldValue(key, "scheduleDaysJson"),
    isRow: isScheduleDay,
    toJson: postedDays,
    onRestore: setDays,
  });

  function updateDay(index: number, patch: Partial<CourseScheduleDay>) {
    setDays((current) => current.map((day, i) => (i === index ? { ...day, ...patch } : day)));
  }

  function addDay() {
    setDays((current) => [...current, { title: "", items: [] }]);
  }

  function removeDay(index: number) {
    setDays((current) => current.filter((_, i) => i !== index));
  }

  return (
    <div className="flex flex-col gap-4">
      <input ref={hidden} type="hidden" name="scheduleDaysJson" value={postedDays(days)} />
      {byPlace(days, (day, dayIndex) => (
        <ScheduleDayCard
          day={day}
          dayNumber={dayIndex + 1}
          onChange={(patch) => updateDay(dayIndex, patch)}
          onRemove={() => removeDay(dayIndex)}
        />
      ))}
      <TapButton
        onClick={addDay}
        disabled={days.length >= MAX_SCHEDULE_DAYS}
        className={`${repeatingItemAddClass} self-start`}
      >
        {days.length >= MAX_SCHEDULE_DAYS
          ? t("courses.dayByDay.daysMax", { max: MAX_SCHEDULE_DAYS })
          : t("courses.dayByDay.addDay")}
      </TapButton>
    </div>
  );
}
