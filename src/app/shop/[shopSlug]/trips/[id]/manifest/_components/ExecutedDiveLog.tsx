"use client";

import type { ReactNode } from "react";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { cardSummaryClass, sectionCardClass } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { ExecutedDive } from "@/db/schema";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { scopedId } from "@/lib/trips/element-id";
import type { ExecutedDiveResult } from "../actions";
import { ExecutedDiveForm } from "./ExecutedDiveForm";

/**
 * One dive's log, for the checkpoint the crew is standing at. The form refuses the reset React
 * gives it after the action: a refusal must leave what the divemaster typed where it was.
 */
export function ExecutedDiveLog({
  idPrefix,
  planned,
  liveDiveSites,
  catalogSpecies,
  speciesBySite,
  executed,
  action,
  timeZone,
  depthUnit,
  checkpoint,
  tripDate,
  tripStartTime = "",
  multiDay = false,
  sightingsOn = true,
  morningReportOn = false,
  headed = true,
  row: inList,
}: {
  /**
   * Drawn as one row of a list rather than a card of its own: this replaces the collapsed line, and
   * the row opens in place to the form (Wrapped up's What happened, one dives block).
   */
  row?: ReactNode;
  /** Scopes this section's element ids to one departure — see `scopedId`. */
  idPrefix?: string;
  /** Whether this log carries its own section heading. */
  headed?: boolean;
  /**
   * `diveLabel` and `plannedSiteLabel` arrive already composed. Both interpolate
   * a runtime value, and a Server Component cannot hand a Client Component a
   * function to do it with — so the page resolves them per planned dive.
   */
  planned: ReadonlyArray<{
    diveNumber: number;
    diveSite: { id: string; name: string } | null;
    diveLabel: string;
    plannedSiteLabel: string;
    /**
     * The whole line the collapsed row shows — "Dive 1 — not recorded yet", or
     * "Dive 1 — Molasses Reef, 18 m, 8:05–8:47". Composed on the server for the
     * reason `diveLabel` is: it interpolates a depth in the shop's unit and two
     * times in the shop's zone, and a Client Component has neither the
     * translator nor the formatters.
     */
    summaryLine: string;
  }>;
  liveDiveSites: ReadonlyArray<{ id: string; name: string }>;
  /**
   * Every species DiveDay carries, in catalog order — the domain of "what did you see". Resolved on
   * the server because the names are DiveDay's copy in the reader's own language (`marineLifeCard`,
   * ADR 20260813-marine-life-is-diveday-copy) and a Client Component has no translator.
   */
  catalogSpecies: ReadonlyArray<{ slug: string; name: string }>;
  /**
   * Each live site's field guide, keyed by site id — the faces that reef is named for, which
   * *order* the picker rather than bounding it. Keyed by site rather than flattened because the
   * ordering follows the *actual site* select above it, which the crew can change mid-form.
   */
  speciesBySite: Readonly<Record<string, ReadonlyArray<{ slug: string; name: string }>>>;
  /**
   * Whether the shop has sightings on (Features). Off, the species field is not drawn and the
   * logged species rides along unseen, so saving the dive never erases it.
   */
  sightingsOn?: boolean;
  /** The shop publishes a Morning Report, so visibility and current are public words. */
  morningReportOn?: boolean;
  executed: ReadonlyArray<{
    executed: ExecutedDive;
    actualSite: { id: string; name: string } | null;
  }>;
  action: (
    previous: ExecutedDiveResult | undefined,
    formData: FormData,
  ) => Promise<ExecutedDiveResult>;
  timeZone: string;
  depthUnit: DepthUnit;
  checkpoint: RollCallCheckpoint;
  tripDate: string;
  tripStartTime?: string;
  multiDay?: boolean;
}) {
  const t = useStaffTranslations();
  const byNumber = new Map(executed.map((row) => [row.executed.diveNumber, row]));
  const activeDiveNumber = Number(/^after_dive_(\d+)$/.exec(checkpoint)?.[1] ?? 0);
  const cards = planned
    .filter(({ diveNumber }) => diveNumber === activeDiveNumber)
    .map(({ diveNumber, diveSite, diveLabel, plannedSiteLabel, summaryLine }) => (
      <div
        key={diveNumber}
        id={scopedId(idPrefix, "executed-dive")}
        className={
          inList ? "scroll-mt-24" : sectionCardClass({ padding: "none", className: "scroll-mt-24" })
        }
      >
        {/* **Collapsed to its summary** (ADR 20260827-the-departure-is-two-working-surfaces decision 2).
                  This is the largest form in the trip namespace and it stood
                  fully open at every after-dive checkpoint — roughly a third
                  of a 2,700px phone screen, between the roll call and the
                  buddy panel, on the surface the ADR calls an instrument.

                  It lives on the Trip page, On the water, beside each dive (ADR
                  20261117-trip-page-clock: one form, one place), never on the
                  Roll call screen where a crew is counting bodies. The same
                  treatment `PreDepartureCheckList` took in slice 5a. */}
        <AutoOpenDetails openOnHash={scopedId(idPrefix, "executed-dive")} className="group/dive">
          <summary
            className={cardSummaryClass({
              className: inList
                ? "group/summary relative min-h-14 items-start px-4 py-3 sm:px-6"
                : "group/summary min-h-14 px-4 py-4",
            })}
          >
            {inList ? (
              <span className="absolute start-1 top-3 sm:start-2.5">
                <SummaryCaret className="group-open/dive:rotate-90" />
              </span>
            ) : (
              <SummaryCaret className="group-open/dive:rotate-90" />
            )}
            {inList ? (
              <span className="min-w-0 flex-1">{inList}</span>
            ) : (
              <span className="text-base font-semibold group-hover/summary:underline">
                {summaryLine}
              </span>
            )}
          </summary>
          <ExecutedDiveForm
            diveNumber={diveNumber}
            plannedSite={diveSite}
            diveLabel={diveLabel}
            plannedSiteLabel={plannedSiteLabel}
            row={byNumber.get(diveNumber)}
            liveDiveSites={liveDiveSites}
            catalogSpecies={catalogSpecies}
            speciesBySite={speciesBySite}
            sightingsOn={sightingsOn}
            morningReportOn={morningReportOn}
            action={action}
            timeZone={timeZone}
            tripDate={tripDate}
            tripStartTime={tripStartTime}
            multiDay={multiDay}
            depthUnit={depthUnit}
          />
        </AutoOpenDetails>
        {/* Paper states the dive's summary line on the Boat tab's sheet
                  (`BoatTabSheet`), never this closed form. */}
      </div>
    ));
  if (!headed) return <>{cards}</>;
  return (
    <section aria-labelledby={scopedId(idPrefix, "executed-dive-heading")}>
      <h2 id={scopedId(idPrefix, "executed-dive-heading")} className={SECTION_TITLE_CLASS}>
        {t("manifest.executedDive.heading")}
      </h2>
      {/* No standing description. "Record the actual site, times, depth and
          conditions after each dive" restated the field labels one tap below
          it, and the summary line now says what state each dive is in — which
          is the thing a crew at a checkpoint actually needs to know. */}
      <div className="mt-4 space-y-4">{cards}</div>
    </section>
  );
}
