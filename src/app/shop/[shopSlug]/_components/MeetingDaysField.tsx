"use client";

import { useRef } from "react";
import { byPlace } from "@/components/ui/by-place";
import { controlClass, Field } from "@/components/ui/form";
import { MAX_MEETING_DAY_GAP_DAYS, type MeetingDayHours } from "@/lib/trips/trip-days";
import { MeetingDayRow } from "./MeetingDayRow";
import { useMeetingDays } from "./use-meeting-days";

/**
 * **How many days, and on which dates**.
 *
 * The count is the box it always was; past one day, a date box per later day
 * appears, filled with the next consecutive dates. Change one to put a gap in
 * the run (an Open Water course on Sat/Sun, Sat/Sun, Sat) and the departure
 * stays one trip with one roster. The later days are held as offsets from day
 * one, so moving the form's own `date` box moves every day with it, gaps kept,
 * the way a board move does. The server re-checks the order and the span
 * (`meetingDaysFor`); this only fills the boxes.
 *
 * **Hours per day**. Each later day carries its own departs and
 * returns boxes, showing the form's own until one is changed: a pool night
 * at 18:00 and an open-water Saturday at 08:00 are one course. A day that
 * follows day one's posts empty hours, so the server takes day one's as
 * submitted rather than a copy this field may have read before the staffer
 * typed into a box that changes without an input event (the board's
 * `ForgivingInput`). The server re-checks each day's hours (`meetingDaysFor`).
 *
 * The date boxes are offered while a day may follow the one before it by more
 * than a day (`MAX_MEETING_DAY_GAP_DAYS`, the whole span since Today and the roll call read a
 * departure's meeting days).
 *
 * Shared by the board's add panel and the departure's edit form, and finds day
 * one through its own form's `date` input rather than a prop, so neither form
 * has to lift its date into state for it.
 */
export function MeetingDaysField({
  label,
  description,
  minDays,
  maxDays,
  defaultCount,
  defaultLaterDates = [],
  defaultLaterHours = [],
  disabled = false,
  className,
}: {
  label: string;
  description?: string;
  minDays: number;
  maxDays: number;
  defaultCount: number;
  /** The stored later days, when they are not consecutive; empty otherwise. */
  defaultLaterDates?: readonly string[];
  /** The stored later days' own hours, one pair per later day; empty for day one's. */
  defaultLaterHours?: readonly MeetingDayHours[];
  /** The add panel's collapsed state: nothing submitted, nothing required. */
  disabled?: boolean;
  className?: string;
}) {
  const countRef = useRef<HTMLInputElement>(null);
  const { days, typed, typeCount, settleCount, setDate, setHour } = useMeetingDays(countRef, {
    maxDays,
    defaultCount,
    defaultLaterDates,
    defaultLaterHours,
  });

  return (
    <div className={className}>
      <Field label={label} description={description}>
        <input
          ref={countRef}
          name="dayCount"
          type="number"
          required={!disabled}
          disabled={disabled}
          min={minDays}
          max={maxDays}
          value={typed}
          onBlur={settleCount}
          onChange={(event) => typeCount(event.currentTarget.value)}
          className={`${controlClass} tabular-nums max-w-40`}
        />
      </Field>
      {MAX_MEETING_DAY_GAP_DAYS > 1 && days.length > 0 ? (
        <div className="mt-4 space-y-4">
          {byPlace(days, (day, index) => (
            <MeetingDayRow
              number={index + 2}
              day={day}
              disabled={disabled}
              onDate={(date) => setDate(index, date)}
              onHour={(edge, value) => setHour(index, edge, value)}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
