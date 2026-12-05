"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ChoicePill, ChoiceRow, controlClass, Field } from "@/components/ui/form";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { juniorRuleForAge } from "@/lib/certifications/junior-rule";
import { JUNIOR_MINIMUM_AGE } from "@/lib/people/age";
import type { DepthUnit } from "@/lib/sites/depth-units";

/** What the departure says about depth, for the junior rule beside a child's age. */
export type JuniorFacts = {
  /** The deepest planned site, in metres as stored; null when none is planned. */
  deepestSiteMeters: number | null;
  depthUnit: DepthUnit;
};

/** Per-input error keyed by the field's form name, e.g. `email-0` or `phone`. */
export type BookingFieldErrors = Record<string, string>;

/** "Use the main contact's email" (task 21), under the email it stands in for. */
export function LeadEmailChoice({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const t = useTranslations();
  return (
    <ChoiceRow
      type="checkbox"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      className="text-sm text-muted"
    >
      {t("party.useMainContactEmail")}
    </ChoiceRow>
  );
}

/**
 * **The parent's "Under 18"** (H-20261013-under-18-on-party). The form asks nobody a date
 * of birth, so without this a parent who booked a twelve-year-old watched her
 * sign her release alone. Stamped on the seat (`minor-N`); the waiver then asks
 * a parent or guardian to co-sign. Controlled so a refused submit keeps the
 * tick, and never remembered with the diver: a child grows up, and the next
 * booking asks again.
 *
 * The last box of each diver's block, drawn as a bordered box at the inputs'
 * width and type size: as a bare checkbox row between the
 * fields it read as a gap in the form rather than a question in it.
 */
export function UnderEighteenChoice({
  index,
  junior,
  type = "diver",
}: {
  index: number;
  junior?: JuniorFacts;
  type?: ParticipantType;
}) {
  const t = useTranslations();
  const [checked, setChecked] = useState(false);
  const [age, setAge] = useState("");
  return (
    <>
      <ChoicePill
        type="checkbox"
        size="field"
        name={`minor-${index}`}
        checked={checked}
        onChange={(event) => setChecked(event.target.checked)}
      >
        {t("party.under18")}
        {checked ? (
          <span className="block text-sm font-normal text-muted">{t("party.under18Hint")}</span>
        ) : null}
      </ChoicePill>
      {checked && junior ? (
        <JuniorAge index={index} junior={junior} type={type} age={age} onAgeChange={setAge} />
      ) : null}
    </>
  );
}

/**
 * **The child's age, and the junior rule for it**. A whole number,
 * optional, never a birth date. The line under it states the limits as the Open
 * Water course page words them; it informs and never stops a booking, and an
 * age under the agency's minimum says the shop will be in touch.
 */
function JuniorAge({
  index,
  junior,
  type,
  age,
  onAgeChange,
}: {
  index: number;
  junior: JuniorFacts;
  type: ParticipantType;
  age: string;
  onAgeChange: (age: string) => void;
}) {
  const t = useTranslations();
  const typed = /^\d{1,2}$/.test(age.trim()) ? Number(age.trim()) : null;
  const found =
    typed === null ? null : juniorRuleForAge(typed, junior.deepestSiteMeters, junior.depthUnit);
  // Depth and supervision are a diver's rules; a snorkeler or rider is only told
  // the minimum age, which the shop follows up on whatever the seat.
  const rule = found && (type === "diver" || found.kind === "below_minimum") ? found : null;
  const depth =
    rule?.kind === "junior"
      ? t(rule.unit === "feet" ? "course.depthUnits.feet" : "course.depthUnits.meters", {
          value: rule.limit,
        })
      : "";
  return (
    <>
      <Field label={t("party.ageLabel")} hint={t("common.optional")} className="text-base">
        <input
          name={`age-${index}`}
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          value={age}
          onChange={(event) => onAgeChange(event.target.value)}
          className={controlClass}
        />
      </Field>
      {rule ? (
        <div aria-live="polite" className="space-y-2 text-sm text-muted">
          <p>
            {rule.kind === "below_minimum"
              ? t("party.juniorBelowMinimum", { age: JUNIOR_MINIMUM_AGE })
              : t(
                  rule.supervision === "professional_or_parent"
                    ? "party.juniorUnderTwelve"
                    : "party.juniorTwelveToFourteen",
                  { age: typed ?? 0, depth },
                )}
          </p>
          {rule.kind === "junior" && rule.deeperSites ? (
            <p>{t("party.juniorDeeperSites")}</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
