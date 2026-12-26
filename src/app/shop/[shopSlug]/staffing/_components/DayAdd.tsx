"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, DateField, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { segmentClass, segmentedTrackClass } from "@/components/ui/segmented";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/**
 * **The one way to add**, on the day it is for: a small "Add" that opens a shift form or a days-off
 * form under that day.
 */
export function DayAdd({
  date,
  dayLabel,
  selfId,
  people,
  createShift,
  saveAway,
  approvalRequired,
}: {
  date: string;
  dayLabel: string;
  selfId: string;
  /** Present for a manager, who may write for anyone. */
  people: { id: string; name: string }[] | undefined;
  createShift: (formData: FormData) => void;
  saveAway: (formData: FormData) => void;
  approvalRequired: boolean;
}) {
  const t = useStaffTranslations();
  const [mode, setMode] = useState<"shift" | "off">("shift");
  const person = people ? (
    <Field label={t("staffing.addShift.person")}>
      <Select name="personId" required defaultValue={selfId} className={controlClass}>
        {people.map((member) => (
          <option key={member.id} value={member.id}>
            {member.name}
          </option>
        ))}
      </Select>
    </Field>
  ) : (
    <input type="hidden" name="personId" value={selfId} />
  );
  return (
    <details className="group/add">
      <summary
        aria-label={t("staffing.mine.addTo", { day: dayLabel })}
        className={`${buttonClass({ variant: "ghost", size: "md" })} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      >
        {t("staffing.mine.add")}
      </summary>
      <div className="mt-3 flex flex-col gap-4 rounded-lg bg-surface-sunken p-3 sm:p-4">
        <div className={`${segmentedTrackClass} w-fit`}>
          {(["shift", "off"] as const).map((id) => (
            <TapButton
              key={id}
              aria-pressed={mode === id}
              onClick={() => setMode(id)}
              className={`min-h-11 px-4 text-sm ${segmentClass({ selected: mode === id })}`}
            >
              {id === "shift" ? t("staffing.mine.tabShift") : t("staffing.mine.tabDayOff")}
            </TapButton>
          ))}
        </div>
        {mode === "shift" ? (
          <FieldGrid as="form" action={createShift} columns={2}>
            {person}
            <input type="hidden" name="date" value={date} />
            <Field label={t("staffing.addShift.starts")}>
              <DateField name="startTime" type="time" required defaultValue="07:00" />
            </Field>
            <Field label={t("staffing.addShift.ends")}>
              <DateField name="endTime" type="time" required defaultValue="15:00" />
            </Field>
            <Field label={t("staffing.addShift.note")} hint={t("staffing.optionalHint")}>
              <input
                name="note"
                maxLength={120}
                className={controlClass}
                placeholder={t("staffing.addShift.notePlaceholder")}
              />
            </Field>
            <FieldActions>
              <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass()}>
                {t("staffing.addShift.submit")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        ) : (
          <FieldGrid as="form" action={saveAway} columns={2}>
            {person}
            <Field label={t("staffing.away.from")}>
              <DateField name="startsOn" required defaultValue={date} />
            </Field>
            <Field label={t("staffing.away.to")}>
              <DateField name="endsOn" required defaultValue={date} />
            </Field>
            <Field label={t("staffing.addShift.note")} hint={t("staffing.optionalHint")}>
              <input
                name="note"
                maxLength={120}
                className={controlClass}
                placeholder={t("staffing.addShift.notePlaceholder")}
              />
            </Field>
            {approvalRequired ? (
              <p className="text-sm text-muted">{t("staffing.mine.needsOk")}</p>
            ) : null}
            <FieldActions>
              <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass()}>
                {t("staffing.away.save")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        )}
      </div>
    </details>
  );
}
