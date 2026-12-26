"use client";

import { RepeatingItemCard, repeatingItemRemoveClass } from "@/components/editor/RepeatingItemCard";
import { controlClass, DateField, Field, FieldGrid, textareaClassFor } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_SCHEDULE_DAY_ITEMS } from "@/lib/training/course-limits";
import type { CourseScheduleDay } from "@/lib/training/courses";

/**
 * Items that would actually be stored — blank lines don't count, because `sanitizeScheduleDays`
 * drops them before the cap is applied server-side.
 */
function countItems(items: string[]): number {
  return items.filter((item) => item.trim()).length;
}

/** One day of the plan: its title, hours, place, and what happens, one item per line. */
export function ScheduleDayCard({
  day,
  dayNumber,
  onChange,
  onRemove,
}: {
  day: CourseScheduleDay;
  dayNumber: number;
  onChange: (patch: Partial<CourseScheduleDay>) => void;
  onRemove: () => void;
}) {
  const t = useStaffTranslations();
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
        <h4 className="font-medium">{t("courses.dayByDay.dayLabel", { number: dayNumber })}</h4>
      }
      remove={
        <TapButton onClick={onRemove} className={repeatingItemRemoveClass}>
          {t("courses.dayByDay.removeDay")}
        </TapButton>
      }
    >
      <FieldGrid columns={1}>
        <Field label={t("courses.dayByDay.dayTitleLabel", { number: dayNumber })}>
          <input
            required={started}
            value={day.title}
            onChange={(event) => onChange({ title: event.target.value })}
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
              onChange={(event) => onChange({ startTime: event.target.value })}
            />
          </Field>
          <Field
            label={t("courses.dayByDay.endTimeLabel", { number: dayNumber })}
            hint={t("courses.edit.optionalHint")}
          >
            <DateField
              type="time"
              value={day.endTime ?? ""}
              onChange={(event) => onChange({ endTime: event.target.value })}
            />
          </Field>
        </FieldGrid>
        <Field
          label={t("courses.dayByDay.meetingPlaceLabel", { number: dayNumber })}
          hint={t("courses.edit.optionalHint")}
        >
          <input
            value={day.meetingPlace ?? ""}
            onChange={(event) => onChange({ meetingPlace: event.target.value })}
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
            onChange={(event) => onChange({ timeNote: event.target.value })}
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
            onChange={(event) => onChange({ items: event.target.value.split("\n") })}
            rows={6}
            maxLength={MAX_SCHEDULE_DAY_ITEMS * 200}
            placeholder={t("courses.dayByDay.itemsPlaceholder")}
            className={textareaClassFor(6)}
          />
        </Field>
      </FieldGrid>
    </RepeatingItemCard>
  );
}
