"use client";

import { type ReactNode, useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import {
  controlClass,
  Field,
  FieldGrid,
  legendClass,
  textareaClassFor,
} from "@/components/ui/form";
import { fill, pluralForm } from "@/i18n/fill";
import { DOCK_DAY_LIMITS } from "@/lib/sites/diver-planning";
import { MAX_COURSE_DIVES, MAX_TRIP_DIVES } from "@/lib/trips/trip-dive-limits";

type DiveOption = { id: string; name: string };
type InitialDive = {
  title: string | null;
  diveSiteId: string | null;
  description: string | null;
  travelMinutes: number | null;
};

export type TripDiveFieldsCopy = {
  heading: string;
  description: string;
  twoTankTrip: string;
  diveCountTripOne: string;
  diveCountTripOther: string;
  numberOfDivesLabel: string;
  diveOptionOne: string;
  diveOptionOther: string;
  diveLegend: string;
  nameLabel: string;
  optionalHint: string;
  namePlaceholderFirst: string;
  namePlaceholderOther: string;
  diveSiteLabel: string;
  noSiteChosen: string;
  travelLabelFirst: string;
  travelLabelOther: string;
  travelHint: string;
  diverFacingDetailsLabel: string;
  footerNote: string;
};

export function TripDiveFields({
  diveSites,
  initialCount = 2,
  count: controlledCount,
  maxDives = MAX_TRIP_DIVES,
  initialDives = [],
  copy,
  disabled = false,
  onCountChange,
  onFirstDiveSiteChange,
  firstDiveSiteDescription,
  frameClassName,
  advancedLabel,
  id,
}: {
  diveSites: DiveOption[];
  initialCount?: number;
  /** Optional parent-owned count, shared with the schedule board quick row. */
  count?: number;
  /** A course session may plan one more dive than an ordinary departure. */
  maxDives?: 4 | 5;
  initialDives?: InitialDive[];
  copy: TripDiveFieldsCopy;
  /**
   * Renders every control inert *and out of the form's submission*. A caller
   * that keeps this block mounted while it is off screen (the schedule board's
   * add panel, which hides rather than unmounts so nothing typed is lost)
   * relies on that: a disabled control submits nothing, so its `plannedDives`
   * cannot collide with a caller's own.
   */
  disabled?: boolean;
  /** Fires when the dive count changes, for a caller mirroring it elsewhere. */
  onCountChange?: (count: number) => void;
  /** Fires when dive one's site changes, likewise. */
  onFirstDiveSiteChange?: (diveSiteId: string) => void;
  /**
   * A line about dive one's site, set as its select's description: the
   * schedule builder's tide at the chosen site, which follows the day's site
   * to dive one's select once its form is expanded. Only dive one's, the site
   * `onFirstDiveSiteChange` reports. Nothing renders while it is empty.
   */
  firstDiveSiteDescription?: ReactNode;
  /**
   * The block's frame (corner, border, fill, padding), replaced whole: it is
   * drawn like the groups around it on whichever form it sits in, so it takes
   * that form's own spelling of their frame and keeps none of its own. A
   * fixed 20px panel corner and 16px phone inset matched neither the trip
   * page's sunken insets nor the schedule builder's 12px fieldsets, and sat
   * inside the builder's 12px add panel (pixel-craft K-95).
   */
  frameClassName: string;
  /** Keep the chosen site visible while secondary dive fields are disclosed on request. */
  advancedLabel?: string;
  /** An anchor for a link straight to the dive count (the manifest's "Change the plan"). */
  id?: string;
}) {
  const [ownCount, setOwnCount] = useState(Math.min(MAX_COURSE_DIVES, Math.max(1, initialCount)));
  const count = Math.min(maxDives, Math.max(1, controlledCount ?? ownCount));
  // Keep previously shown uncontrolled fields mounted so switching away from a
  // five-dive course does not discard its draft; hidden fields cannot submit.
  const [mostShown, setMostShown] = useState(count);
  useEffect(() => setMostShown((shown) => Math.max(shown, count)), [count]);

  return (
    <section
      // `hidden` rather than unmounted, when a caller asks: React drops the
      // state of an unmounted subtree, and these are a staff member's typed
      // dive plans.
      hidden={disabled}
      id={id}
      className={frameClassName}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="font-semibold">{copy.heading}</h2>
          <p className="mt-1 max-w-xl text-sm text-muted">
            {fill(copy.description, {
              tripShape:
                count === 2
                  ? copy.twoTankTrip
                  : fill(
                      pluralForm(count, {
                        one: copy.diveCountTripOne,
                        other: copy.diveCountTripOther,
                      }),
                      { count },
                    ),
            })}
          </p>
        </div>
        <FieldGrid columns={1} className="shrink-0 sm:w-36">
          <Field label={copy.numberOfDivesLabel}>
            <select
              name="plannedDives"
              value={count}
              disabled={disabled}
              onChange={(event) => {
                const next = Number(event.target.value);
                setOwnCount(next);
                onCountChange?.(next);
              }}
              className={controlClass}
            >
              {Array.from({ length: maxDives }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {fill(value === 1 ? copy.diveOptionOne : copy.diveOptionOther, { count: value })}
                </option>
              ))}
            </select>
          </Field>
        </FieldGrid>
      </div>

      <div className="mt-5 grid gap-3">
        {Array.from({ length: Math.max(count, mostShown) }, (_, index) => {
          const initial = initialDives[index];
          const number = index + 1;
          const nameField = (
            <>
              <Field label={copy.nameLabel} hint={copy.optionalHint}>
                <input
                  name={`dive-${number}-title`}
                  type="text"
                  maxLength={120}
                  defaultValue={initial?.title ?? ""}
                  placeholder={number === 1 ? copy.namePlaceholderFirst : copy.namePlaceholderOther}
                  className={controlClass}
                />
              </Field>
            </>
          );
          const siteField = (
            <>
              <Field
                label={copy.diveSiteLabel}
                hint={copy.optionalHint}
                description={number === 1 ? firstDiveSiteDescription : undefined}
              >
                <select
                  name={`dive-${number}-siteId`}
                  defaultValue={initial?.diveSiteId ?? ""}
                  onChange={
                    number === 1
                      ? (event) => onFirstDiveSiteChange?.(event.target.value)
                      : undefined
                  }
                  className={controlClass}
                >
                  <option value="">{copy.noSiteChosen}</option>
                  {diveSites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          );
          const extraFields = (
            <>
              {/* Per leg, not per trip: a departure is dock -> A -> B -> dock
                    and the legs are order-dependent, so one number on the trip
                    could never say "10 minutes out to the house reef, 25 across
                    to the wall" (ADR 20260815-per-leg-travel-minutes). Left
                    blank it stays on the shop's own ride-out figure, which is
                    what every departure read before this box existed. */}
              <Field
                label={number === 1 ? copy.travelLabelFirst : copy.travelLabelOther}
                hint={copy.travelHint}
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
                label={copy.diverFacingDetailsLabel}
                hint={copy.optionalHint}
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
          return (
            <fieldset
              key={number}
              disabled={disabled || number > count}
              hidden={number > count}
              className="rounded-inset border border-border bg-surface p-4"
            >
              <legend className={`${legendClass} text-sm font-semibold text-primary`}>
                {fill(copy.diveLegend, { number })}
              </legend>
              {advancedLabel ? (
                <>
                  <FieldGrid columns={1} className="mt-1">
                    {siteField}
                  </FieldGrid>
                  <details className="group/dive-options mt-3">
                    <summary className={buttonClass({ variant: "link", size: "sm", flush: true })}>
                      {advancedLabel}
                      <DisclosureCaret
                        direction="down"
                        className="group-open/dive-options:rotate-180"
                      />
                    </summary>
                    <FieldGrid columns={2} className="mt-3">
                      {nameField}
                      {extraFields}
                    </FieldGrid>
                  </details>
                </>
              ) : (
                <FieldGrid columns={2} className="mt-1">
                  {nameField}
                  {siteField}
                  {extraFields}
                </FieldGrid>
              )}
            </fieldset>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-muted">{copy.footerNote}</p>
    </section>
  );
}
