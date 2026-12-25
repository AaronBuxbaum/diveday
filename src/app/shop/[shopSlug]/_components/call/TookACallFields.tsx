"use client";

import { useState } from "react";
import {
  ChoiceFieldset,
  ChoicePill,
  controlClass,
  DateField,
  Field,
  FieldGrid,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import {
  CALL_OUTCOMES,
  type CallOutcome,
  callOutcomeNeeds,
  isCallOutcome,
} from "@/lib/messages/took-a-call";

const OUTCOME_KEYS: Record<CallOutcome, StaffMessageKey> = {
  "date-request": "calls.outcome.dateRequest",
  waitlist: "calls.outcome.waitlist",
};

export type CallDeparture = { id: string; label: string };

/**
 * The half of a call with no seat to book that changes with the answer: which
 * full departure, or what day they were asking for.
 *
 * **Every group is always in the DOM, and the inactive ones are `disabled`
 * fieldsets.** A `disabled` fieldset submits none of its controls and runs none
 * of their constraint validation, so this is behaviourally identical to
 * mounting the group only when it is chosen — with one difference that matters
 * here: the kept draft (ADR 20260906-before-you-ask, decision 3) is applied
 * once, on mount, by `applyFormFields` walking the controls that exist *at that
 * moment*. Mounted conditionally, a call interrupted halfway would come back
 * with the caller's name restored, the outcome radio re-clicked, and the
 * departure they had already chosen silently gone — a partial restore, which is
 * worse than none because nothing on screen says a field was dropped.
 *
 * The radios are uncontrolled with a delegated `onChange`, for the same reason:
 * `applyFormFields` restores a radio by `click()`ing it, and a delegated
 * handler hears that exactly the way it hears a staffer's own tap.
 */
export function TookACallFields({
  departures,
  defaultOutcome = null,
  waitlistOn = true,
}: {
  departures: readonly CallDeparture[];
  /** The shop keeps a wait list (the Features page); off, a call cannot end on one. */
  waitlistOn?: boolean;
  /** What the last submission chose, so a refusal comes back on the same branch. */
  defaultOutcome?: CallOutcome | null;
}) {
  const t = useStaffTranslations();
  const [outcome, setOutcome] = useState<CallOutcome | null>(defaultOutcome);
  const needsDeparture = outcome !== null && callOutcomeNeeds(outcome, "departure");
  const isRequest = outcome === "date-request";

  return (
    <>
      <ChoiceFieldset
        legend={t("calls.outcomeHeading")}
        required
        className="mt-6"
        bodyClassName="grid gap-2"
        onChange={(event) => {
          const target = event.target;
          if (!(target instanceof HTMLInputElement) || target.name !== "outcome") return;
          if (isCallOutcome(target.value)) setOutcome(target.value);
        }}
      >
        {CALL_OUTCOMES.filter((option) => waitlistOn || option !== "waitlist").map((option) => (
          <ChoicePill
            key={option}
            type="radio"
            name="outcome"
            value={option}
            required
            defaultChecked={option === defaultOutcome}
          >
            {t(OUTCOME_KEYS[option])}
          </ChoicePill>
        ))}
      </ChoiceFieldset>

      <fieldset disabled={!needsDeparture} className={needsDeparture ? "mt-6" : "hidden"}>
        {departures.length === 0 ? (
          <p className="text-sm text-muted">{t("calls.noDepartures")}</p>
        ) : (
          <FieldGrid>
            <Field label={t("calls.departureLabel")}>
              <Select name="tripId" required defaultValue="" className={controlClass}>
                <option value="" disabled>
                  {t("calls.departureUnchosen")}
                </option>
                {departures.map((departure) => (
                  <option key={departure.id} value={departure.id}>
                    {departure.label}
                  </option>
                ))}
              </Select>
            </Field>
          </FieldGrid>
        )}
      </fieldset>

      <fieldset disabled={!isRequest} className={isRequest ? "mt-6" : "hidden"}>
        <FieldGrid columns={2}>
          <Field label={t("calls.interestLabel")} className="sm:col-span-2">
            <input
              name="interest"
              required
              maxLength={200}
              placeholder={t("calls.interestPlaceholder")}
              className={controlClass}
            />
          </Field>
          <Field label={t("calls.preferredDateLabel")} hint={t("seatDiver.optionalHint")}>
            <DateField name="preferredDate" className="tabular-nums" />
          </Field>
          <Field label={t("calls.diversLabel")} hint={t("seatDiver.optionalHint")}>
            <input
              name="divers"
              type="number"
              inputMode="numeric"
              min={1}
              max={12}
              className={controlClass}
            />
          </Field>
          <Field
            label={t("calls.noteLabel")}
            hint={t("seatDiver.optionalHint")}
            className="sm:col-span-2"
          >
            <textarea name="message" rows={3} maxLength={1500} className={textareaClassFor(3)} />
          </Field>
        </FieldGrid>
      </fieldset>
    </>
  );
}
