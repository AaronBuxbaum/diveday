"use client";

import { useEffect, useRef, useState } from "react";
import {
  RepeatingItemCard,
  repeatingItemAddClass,
  repeatingItemRemoveClass,
} from "@/components/editor/RepeatingItemCard";
import { byPlace } from "@/components/ui/by-place";
import { controlClass, DateField, Field, FieldGrid, textareaClassFor } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_SCHEDULE_DAY_ITEMS, MAX_SCHEDULE_DAYS } from "@/lib/training/course-limits";
import type { CourseScheduleDay } from "@/lib/training/courses";
import { isScheduleDay } from "./draft-guards";
import { draftFieldValue } from "./UnsavedChangesGuard";

/**
 * Items that would actually be stored — blank lines don't count, because `sanitizeScheduleDays`
 * drops them before the cap is applied server-side.
 */
function countItems(items: string[]): number {
  return items.filter((item) => item.trim()).length;
}

/**
 * Real per-day controls instead of one textarea round-tripped through an implicit "Day 1 —
 * 8:15am–5:30pm" formatting convention.
 */
// length-ok: over the limit when the rule was set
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
  const hidden = useRef<HTMLInputElement>(null);

  // The plan as the writer last left it, if this visit is a return to unsaved work. These rows live
  // in React state and post one hidden field, so `UnsavedChangesGuard` cannot restore them by
  // assignment — see `draftFieldValue`.
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const draft = draftFieldValue(storageKey, "scheduleDaysJson");
    if (!draft || draft === JSON.stringify(initialDays)) return;
    try {
      const saved: unknown = JSON.parse(draft);
      if (!Array.isArray(saved) || !saved.every(isScheduleDay)) return;
      setDays(saved);
    } catch {
      return;
    }
    hidden.current?.dispatchEvent(new Event("input", { bubbles: true }));
  }, [storageKey, initialDays]);

  function updateDay(index: number, patch: Partial<CourseScheduleDay>) {
    setDays((current) => current.map((day, i) => (i === index ? { ...day, ...patch } : day)));
  }

  function addDay() {
    setDays((current) => [...current, { title: "", items: [] }]);
  }

  function removeDay(index: number) {
    setDays((current) => current.filter((_, i) => i !== index));
  }

  /** One item per line, the same shape the Included / Not included boxes use. */
  function updateItems(dayIndex: number, value: string) {
    setDays((current) =>
      current.map((day, i) => (i === dayIndex ? { ...day, items: value.split("\n") } : day)),
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <input ref={hidden} type="hidden" name="scheduleDaysJson" value={JSON.stringify(days)} />
      {byPlace(days, (day, dayIndex) => {
        const dayNumber = dayIndex + 1;
        // A row nobody touched is dropped on save; one with anything in it needs its title.
        const started = Boolean(
          day.title.trim() ||
            day.startTime ||
            day.endTime ||
            day.timeNote?.trim() ||
            day.meetingPlace?.trim() ||
            countItems(day.items),
        );
        return (
          <RepeatingItemCard
            title={
              <h4 className="font-medium">
                {t("courses.dayByDay.dayLabel", { number: dayNumber })}
              </h4>
            }
            remove={
              <button
                type="button"
                onClick={() => removeDay(dayIndex)}
                className={repeatingItemRemoveClass}
              >
                {t("courses.dayByDay.removeDay")}
              </button>
            }
          >
            <FieldGrid columns={1}>
              <Field label={t("courses.dayByDay.dayTitleLabel", { number: dayNumber })}>
                <input
                  required={started}
                  value={day.title}
                  onChange={(event) => updateDay(dayIndex, { title: event.target.value })}
                  maxLength={160}
                  placeholder={t("courses.dayByDay.dayTitlePlaceholder")}
                  className={controlClass}
                />
              </Field>
              <FieldGrid columns={2}>
                <Field
                  label={t("courses.dayByDay.startTimeLabel", { number: dayNumber })}
                  hint={t("courses.edit.optionalHint")}
                >
                  <DateField
                    type="time"
                    value={day.startTime ?? ""}
                    onChange={(event) => updateDay(dayIndex, { startTime: event.target.value })}
                  />
                </Field>
                <Field
                  label={t("courses.dayByDay.endTimeLabel", { number: dayNumber })}
                  hint={t("courses.edit.optionalHint")}
                >
                  <DateField
                    type="time"
                    value={day.endTime ?? ""}
                    onChange={(event) => updateDay(dayIndex, { endTime: event.target.value })}
                  />
                </Field>
              </FieldGrid>
              <Field
                label={t("courses.dayByDay.meetingPlaceLabel", { number: dayNumber })}
                hint={t("courses.edit.optionalHint")}
              >
                <input
                  value={day.meetingPlace ?? ""}
                  onChange={(event) => updateDay(dayIndex, { meetingPlace: event.target.value })}
                  maxLength={240}
                  placeholder={t("courses.dayByDay.meetingPlacePlaceholder")}
                  className={controlClass}
                />
              </Field>
              <Field
                label={t("courses.dayByDay.timeNoteLabel", { number: dayNumber })}
                hint={t("courses.edit.optionalHint")}
                description={t("courses.dayByDay.timeNoteDescription")}
              >
                <input
                  value={day.timeNote ?? ""}
                  onChange={(event) => updateDay(dayIndex, { timeNote: event.target.value })}
                  maxLength={120}
                  placeholder={t("courses.dayByDay.timeNotePlaceholder")}
                  title={t("courses.dayByDay.timeNoteTitle")}
                  className={controlClass}
                />
              </Field>
            </FieldGrid>

            <FieldGrid columns={1} className="mt-4">
              <Field
                label={t("courses.dayByDay.whatHappens", { number: dayNumber })}
                hint={t("courses.edit.optionalHint")}
                description={t("courses.edit.oneItemPerLine")}
                error={
                  countItems(day.items) > MAX_SCHEDULE_DAY_ITEMS
                    ? t("courses.dayByDay.itemsOverMax", { max: MAX_SCHEDULE_DAY_ITEMS })
                    : undefined
                }
              >
                <textarea
                  value={day.items.join("\n")}
                  onChange={(event) => updateItems(dayIndex, event.target.value)}
                  rows={6}
                  maxLength={MAX_SCHEDULE_DAY_ITEMS * 200}
                  placeholder={t("courses.dayByDay.itemsPlaceholder")}
                  className={textareaClassFor(6)}
                />
              </Field>
            </FieldGrid>
          </RepeatingItemCard>
        );
      })}
      <button
        type="button"
        onClick={addDay}
        disabled={days.length >= MAX_SCHEDULE_DAYS}
        className={`${repeatingItemAddClass} self-start`}
      >
        {days.length >= MAX_SCHEDULE_DAYS
          ? t("courses.dayByDay.daysMax", { max: MAX_SCHEDULE_DAYS })
          : t("courses.dayByDay.addDay")}
      </button>
    </div>
  );
}
