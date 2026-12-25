"use client";

import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import {
  controlClass,
  Field,
  FieldGrid,
  legendClass,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { DOCK_DAY_LIMITS } from "@/lib/sites/diver-planning";

export type DiveOption = { id: string; name: string };
export type InitialDive = {
  title: string | null;
  diveSiteId: string | null;
  description: string | null;
  travelMinutes: number | null;
};

type DiveProps = { number: number; initial: InitialDive | undefined };

/** One dive of the plan: its name, site, ride out and details. A dive not shown submits nothing. */
export function TripDiveFieldset({
  number,
  initial,
  diveSites,
  shown,
  disabled,
  advancedLabel,
  siteDescription,
  onSiteChange,
}: DiveProps & {
  diveSites: DiveOption[];
  shown: boolean;
  disabled: boolean;
  advancedLabel?: string;
  siteDescription?: ReactNode;
  onSiteChange?: (diveSiteId: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <fieldset
      disabled={disabled || !shown}
      hidden={!shown}
      className="rounded-inset border border-border bg-surface p-4"
    >
      <legend className={`${legendClass} text-sm font-semibold text-primary`}>
        {t("shared.tripDiveFields.diveLegend", { number })}
      </legend>
      {advancedLabel ? (
        <>
          <FieldGrid columns={1} className="mt-1">
            <DiveSiteField
              number={number}
              initial={initial}
              diveSites={diveSites}
              description={siteDescription}
              onChange={onSiteChange}
            />
          </FieldGrid>
          <details className="group/dive-options mt-3">
            <summary className={buttonClass({ variant: "link", size: "sm", flush: true })}>
              {advancedLabel}
              <DisclosureCaret direction="down" className="group-open/dive-options:rotate-180" />
            </summary>
            <FieldGrid columns={2} className="mt-3">
              <DiveNameField number={number} initial={initial} />
              <DiveDetailFields number={number} initial={initial} />
            </FieldGrid>
          </details>
        </>
      ) : (
        <FieldGrid columns={2} className="mt-1">
          <DiveNameField number={number} initial={initial} />
          <DiveSiteField
            number={number}
            initial={initial}
            diveSites={diveSites}
            description={siteDescription}
            onChange={onSiteChange}
          />
          <DiveDetailFields number={number} initial={initial} />
        </FieldGrid>
      )}
    </fieldset>
  );
}

function DiveNameField({ number, initial }: DiveProps) {
  const t = useStaffTranslations();
  return (
    <Field
      label={t("shared.tripDiveFields.nameLabel")}
      hint={t("shared.tripDiveFields.optionalHint")}
    >
      <input
        name={`dive-${number}-title`}
        type="text"
        maxLength={120}
        defaultValue={initial?.title ?? ""}
        placeholder={
          number === 1
            ? t("shared.tripDiveFields.namePlaceholderFirst")
            : t("shared.tripDiveFields.namePlaceholderOther")
        }
        className={controlClass}
      />
    </Field>
  );
}

function DiveSiteField({
  number,
  initial,
  diveSites,
  description,
  onChange,
}: DiveProps & {
  diveSites: DiveOption[];
  description?: ReactNode;
  onChange?: (diveSiteId: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <Field
      label={t("shared.tripDiveFields.diveSiteLabel")}
      hint={t("shared.tripDiveFields.optionalHint")}
      description={description}
    >
      <Select
        name={`dive-${number}-siteId`}
        defaultValue={initial?.diveSiteId ?? ""}
        onChange={onChange && ((event) => onChange(event.target.value))}
        className={controlClass}
      >
        <option value="">{t("shared.tripDiveFields.noSiteChosen")}</option>
        {diveSites.map((site) => (
          <option key={site.id} value={site.id}>
            {site.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function DiveDetailFields({ number, initial }: DiveProps) {
  const t = useStaffTranslations();
  return (
    <>
      {/* Per leg, not per trip: a departure is dock -> A -> B -> dock
                    and the legs are order-dependent, so one number on the trip
                    could never say "10 minutes out to the house reef, 25 across
                    to the wall" (ADR 20260815-per-leg-travel-minutes). Left
                    blank it stays on the shop's own ride-out figure, which is
                    what every departure read before this box existed. */}
      <Field
        label={
          number === 1
            ? t("shared.tripDiveFields.travelLabelFirst")
            : t("shared.tripDiveFields.travelLabelOther")
        }
        hint={t("shared.tripDiveFields.travelHint")}
      >
        <input
          name={`dive-${number}-travelMinutes`}
          type="number"
          inputMode="numeric"
          min={DOCK_DAY_LIMITS.boatRideMinutes.min}
          max={DOCK_DAY_LIMITS.boatRideMinutes.max}
          step={5}
          defaultValue={initial?.travelMinutes ?? ""}
          className={`${controlClass} tabular-nums`}
        />
      </Field>
      <Field
        label={t("shared.tripDiveFields.diverFacingDetailsLabel")}
        hint={t("shared.tripDiveFields.optionalHint")}
        className="sm:col-span-2"
      >
        <textarea
          name={`dive-${number}-description`}
          rows={2}
          maxLength={500}
          defaultValue={initial?.description ?? ""}
          className={textareaClassFor(2)}
        />
      </Field>
    </>
  );
}
