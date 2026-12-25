"use client";

import { DateField, Field } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { LaterMeetingDay } from "./use-meeting-days";

/** One later day's date, departs and returns boxes; hours it follows day one for post empty. */
export function MeetingDayRow({
  number,
  day,
  disabled,
  onDate,
  onHour,
}: {
  number: number;
  day: LaterMeetingDay;
  disabled: boolean;
  onDate: (date: string) => void;
  onHour: (edge: "start" | "end", value: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label={t("schedule.builder.meetingDayLabel", { number })}>
        <DateField
          name="meetingDate"
          required={!disabled}
          disabled={disabled}
          value={day.date}
          onChange={(event) => onDate(event.currentTarget.value)}
        />
      </Field>
      <Field
        label={t("schedule.builder.meetingDayStartLabel", { number })}
        below={
          <input
            type="hidden"
            name="meetingStart"
            disabled={disabled}
            value={day.ownHours?.start ?? ""}
          />
        }
      >
        <DateField
          type="time"
          required={!disabled && day.ownHours !== null}
          disabled={disabled}
          value={day.hours.start}
          onChange={(event) => onHour("start", event.currentTarget.value)}
        />
      </Field>
      <Field
        label={t("schedule.builder.meetingDayEndLabel", { number })}
        below={
          <input
            type="hidden"
            name="meetingEnd"
            disabled={disabled}
            value={day.ownHours?.end ?? ""}
          />
        }
      >
        <DateField
          type="time"
          required={!disabled && day.ownHours !== null}
          disabled={disabled}
          value={day.hours.end}
          onChange={(event) => onHour("end", event.currentTarget.value)}
        />
      </Field>
    </div>
  );
}
