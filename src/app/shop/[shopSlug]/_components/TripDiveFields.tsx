"use client";

import { type ReactNode, useState } from "react";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_COURSE_DIVES, MAX_TRIP_DIVES } from "@/lib/trips/trip-dive-limits";
import { type DiveOption, type InitialDive, TripDiveFieldset } from "./TripDiveFieldset";

export function TripDiveFields({
  diveSites,
  initialCount = 2,
  count: controlledCount,
  maxDives = MAX_TRIP_DIVES,
  initialDives = [],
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
  const t = useStaffTranslations();
  const [ownCount, setOwnCount] = useState(Math.min(MAX_COURSE_DIVES, Math.max(1, initialCount)));
  const count = Math.min(maxDives, Math.max(1, controlledCount ?? ownCount));
  // Keep previously shown uncontrolled fields mounted so switching away from a
  // five-dive course does not discard its draft; hidden fields cannot submit.
  const [mostShown, setMostShown] = useState(count);
  if (count > mostShown) setMostShown(count);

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
          <h2 className="font-semibold">{t("shared.tripDiveFields.heading")}</h2>
          <p className="mt-1 max-w-xl text-sm text-muted">
            {t("shared.tripDiveFields.description", {
              tripShape:
                count === 2
                  ? t("shared.tripDiveFields.twoTankTrip")
                  : t("shared.tripDiveFields.diveCountTrip", { count }),
            })}
          </p>
        </div>
        <FieldGrid columns={1} className="shrink-0 sm:w-36">
          <Field label={t("shared.tripDiveFields.numberOfDivesLabel")}>
            <Select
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
                  {t("shared.tripDiveFields.diveOption", { count: value })}
                </option>
              ))}
            </Select>
          </Field>
        </FieldGrid>
      </div>

      <div className="mt-5 grid gap-3">
        {Array.from({ length: Math.max(count, mostShown) }, (_, index) => index + 1).map(
          (number) => (
            <TripDiveFieldset
              key={number}
              number={number}
              initial={initialDives[number - 1]}
              diveSites={diveSites}
              shown={number <= count}
              disabled={disabled}
              advancedLabel={advancedLabel}
              siteDescription={number === 1 ? firstDiveSiteDescription : undefined}
              onSiteChange={number === 1 ? onFirstDiveSiteChange : undefined}
            />
          ),
        )}
      </div>
      <p className="mt-3 text-xs text-muted">{t("shared.tripDiveFields.footerNote")}</p>
    </section>
  );
}
