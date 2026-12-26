"use client";

import { useId, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { controlClass, DateField, Field, FieldGrid } from "@/components/ui/form";
import { heldChoice } from "@/components/ui/held-choice";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { calendarDateWeekday, isValidCalendarDate } from "@/lib/time/calendar-date";

/** Sunday-first day numbers, matching `src/lib/trips/recurrence.ts`'s bit order. */
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/**
 * The cadence a series already runs on, for the editing surface. Absent when
 * this is the create form, which starts from "Doesn't repeat".
 */
export type RepeatFieldsInitial = {
  intervalWeeks: number;
  /** Ascending day numbers, 0 = Sunday. */
  weekdays: number[];
  endsOn: string | null;
};

/**
 * "How often", "Repeats on", and "Ends" — the three questions a repeating
 * departure actually has, and none it doesn't.
 *
 * The count this replaced ("Number of trips") was the old model showing
 * through: a series was a fixed batch of dates, so somebody had to name a total
 * up front. Shops don't run seasons of eight; they run a Saturday charter, and
 * they run it until they stop. So the default here is a run with **no end**,
 * and "Ends" is the exception a shop opts into (ADR
 * 20260810-open-ended-recurring-trips).
 *
 * "Repeats on" is the other half of the same correction. A cadence week can
 * fire on any set of weekdays — Monday and Thursday is one series, not two, and
 * "every day" is simply all seven checked, which is what the shortcut sets. The
 * chosen date's own weekday is pre-checked, so a shop that picks a Saturday and
 * says "every week" gets Saturdays without touching this at all.
 */
export function RepeatFields({
  startDate,
  weekdayNames,
  initial,
}: {
  /** The departure's own date (`YYYY-MM-DD`), whose weekday seeds the picker. */
  startDate: string;
  /** Sunday first, spelled for the request locale by `Intl` on the server. */
  weekdayNames: readonly string[];
  /**
   * The cadence to open on. Given, this is the *edit* form: it starts on the
   * shop's real answer, drops "Doesn't repeat" (stopping a run is its own
   * control, and not the same act as editing one), and never re-seeds itself
   * from the date.
   */
  initial?: RepeatFieldsInitial;
}) {
  const t = useStaffTranslations();
  const editing = initial !== undefined;
  const [intervalWeeks, setIntervalWeeks] = useState(String(initial?.intervalWeeks ?? 0));
  const repeats = intervalWeeks !== "0";
  const [endsOnDate, setEndsOnDate] = useState(initial?.endsOn != null);
  const startWeekday = isValidCalendarDate(startDate) ? calendarDateWeekday(startDate) : null;
  const [chosen, setChosen] = useState<readonly number[]>(initial?.weekdays ?? []);
  const groupId = useId();

  // The picker follows the date field while it is still only a default: a shop
  // that changes the date after choosing a cadence should not have to come back
  // and re-check the new weekday. `touched` is what stops this from ever
  // overwriting an answer somebody actually gave — and an edit form opens on a
  // real answer, so it is touched from the start.
  const [touched, setTouched] = useState(editing);
  const seeded = repeats && startWeekday !== null ? [startWeekday] : [];
  const weekdays = touched ? chosen : seeded;

  const everyDay = weekdays.length === WEEKDAYS.length;
  const toggleWeekday = (day: number) => {
    setTouched(true);
    setChosen(
      weekdays.includes(day) ? weekdays.filter((value) => value !== day) : [...weekdays, day],
    );
  };

  // No outer margin: the schedule builder sets this group first under its
  // fieldset's legend, where an `mt-4` opened it 16px lower than the fieldset
  // beside it. A caller that puts something above it spaces it itself.
  return (
    <div className="flex flex-col gap-5">
      <FieldGrid columns={2} className="gap-y-5">
        <Field label={t("schedule.builder.howOftenLabel")}>
          <Select
            name="repeatIntervalWeeks"
            value={intervalWeeks}
            onChange={(event) => {
              setIntervalWeeks(event.currentTarget.value);
              if (event.currentTarget.value === "0") {
                setTouched(false);
                setEndsOnDate(false);
              }
            }}
            className={controlClass}
          >
            {/* Absent while editing: "stop repeating" is its own control on the
                trip page, and it is a different act from changing a cadence —
                offering it here would let a shop end a run by picking an option
                labelled as a frequency. */}
            {editing ? null : <option value="0">{t("schedule.builder.doesntRepeat")}</option>}
            <option value="1">{t("schedule.builder.everyWeek")}</option>
            <option value="2">{t("schedule.builder.every2Weeks")}</option>
            <option value="4">{t("schedule.builder.every4Weeks")}</option>
          </Select>
        </Field>
        <Field label={t("schedule.builder.endsLabel")}>
          <Select
            value={endsOnDate ? "on" : "never"}
            disabled={!repeats}
            onChange={(event) => setEndsOnDate(event.currentTarget.value === "on")}
            className={`${controlClass} disabled:cursor-not-allowed disabled:opacity-60`}
          >
            <option value="never">{t("schedule.builder.endsNever")}</option>
            <option value="on">{t("schedule.builder.endsOnChoice")}</option>
          </Select>
        </Field>
      </FieldGrid>

      {/* A fieldset rather than a `<Field>`: seven toggles are one answer, and
          the legend is what tells a screen reader they belong together. */}
      <fieldset disabled={!repeats} className="disabled:opacity-60">
        <legend className="text-sm font-medium" id={groupId}>
          {t("schedule.builder.repeatsOnLabel")}
        </legend>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {WEEKDAYS.map((day) => {
            const on = weekdays.includes(day);
            return (
              <label
                key={day}
                // The checkbox inside is visually hidden, so the focus ring has
                // to be drawn by the chip that stands in for it — otherwise a
                // keyboard user tabs through seven invisible controls.
                className={buttonClass({
                  variant: on ? "primary" : "secondary",
                  size: "sm",
                  shape: "pill",
                  className: "min-w-12 has-[:focus-visible]:focus-ring",
                })}
              >
                {/* The checkbox itself is the state — visually replaced by the
                    chip, never removed, so keyboard focus and the form's own
                    submission both still work. */}
                <input
                  type="checkbox"
                  name="repeatWeekday"
                  value={day}
                  ref={heldChoice(on)}
                  checked={on}
                  onChange={() => toggleWeekday(day)}
                  className="sr-only"
                />
                {weekdayNames[day]}
              </label>
            );
          })}
          <TapButton
            aria-pressed={everyDay}
            onClick={() => {
              setTouched(true);
              setChosen(everyDay ? (startWeekday === null ? [] : [startWeekday]) : [...WEEKDAYS]);
            }}
            className={buttonClass({ variant: "ghost", size: "sm", shape: "pill" })}
          >
            {t("schedule.builder.everyDay")}
          </TapButton>
        </div>
      </fieldset>

      {endsOnDate ? (
        <Field label={t("schedule.builder.endsOnLabel")}>
          <DateField
            name="repeatEndsOn"
            min={startDate}
            defaultValue={initial?.endsOn ?? undefined}
            required
          />
        </Field>
      ) : null}
    </div>
  );
}
