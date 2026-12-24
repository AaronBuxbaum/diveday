"use client";

import { type ReactNode, useActionState, useReducer, useState } from "react";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { cardSummaryClass, sectionCardClass } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { controlClass, Field, FieldGrid, FormStatus, textareaClassFor } from "@/components/ui/form";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { ExecutedDive } from "@/db/schema";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import { isOneOf } from "@/lib/platform/is-one-of";
import { type DepthUnit, maxEnteredDepth, metersToFeet } from "@/lib/sites/depth-units";
import { scopedId } from "@/lib/trips/element-id";
import {
  PLAN_CHANGE_NOTE_MAX,
  PLAN_CHANGE_REASONS,
  type PlanChangeReason,
} from "@/lib/trips/plan-change";
import type { ExecutedDiveResult } from "../actions";
import { DiveTimeFields } from "./DiveTimeFields";
import { executedDiveSiteReducer } from "./executed-dive-site";
import { SpeciesPicker } from "./SpeciesPicker";

/**
 * The words this surface needs, resolved on the server and handed down —
 * `staffTranslator` is server-side only, and this became a Client Component so
 * a refusal could be shown beside the form that caused it.
 */
export type ExecutedDiveLabels = {
  // copy-type-ok: there when the rule was set
  heading: string;
  // copy-type-ok: there when the rule was set
  actualSite: string;
  // copy-type-ok: there when the rule was set
  unknown: string;
  // copy-type-ok: there when the rule was set
  maxDepth: string;
  // copy-type-ok: there when the rule was set
  diveDate: string;
  // copy-type-ok: there when the rule was set
  changeDiveDate: string;
  // copy-type-ok: there when the rule was set
  enteredAt: string;
  // copy-type-ok: there when the rule was set
  exitedAt: string;
  // copy-type-ok: there when the rule was set
  visibility: string;
  // copy-type-ok: there when the rule was set
  current: string;
  /** Under visibility and current while the shop publishes its Morning Report. */
  // copy-type-ok: there when the rule was set
  onMorningReport: string;
  // copy-type-ok: there when the rule was set
  observedSpecies: string;
  /** The six words that say this is not an internal note. */
  // copy-type-ok: there when the rule was set
  observedSpeciesHint: string;
  /** The empty option: a dive where nothing stood out is an ordinary dive. */
  /** "Add “{name}”", the name filled in as it is typed. */
  // copy-type-ok: there when the rule was set
  speciesAddTyped: string;
  // copy-type-ok: there when the rule was set
  speciesPlaceholder: string;
  /**
   * **Why the boat did not dive the plan**. Four coded reasons plus an empty option, because this
   * one reaches a diver's own record and has to arrive in their language.
   */
  // copy-type-ok: there when the rule was set
  planChangeReason: string;
  planChangeReasonOptions: Record<PlanChangeReason, string>;
  /** The staff-only note beside it, and the six words that say so. */
  // copy-type-ok: there when the rule was set
  planChangeNote: string;
  // copy-type-ok: there when the rule was set
  planChangeNoteHint: string;
  // copy-type-ok: there when the rule was set
  optional: string;
  // copy-type-ok: there when the rule was set
  save: string;
  // copy-type-ok: there when the rule was set
  saved: string;
  /** One per refusal `saveExecutedDiveAction` can return. */
  refusals: Record<Extract<ExecutedDiveResult, { status: "error" }>["reason"], string>;
};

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
  labels,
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
  labels: ExecutedDiveLabels;
  timeZone: string;
  depthUnit: DepthUnit;
  checkpoint: RollCallCheckpoint;
  tripDate: string;
  tripStartTime?: string;
  multiDay?: boolean;
}) {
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
            labels={labels}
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
        {labels.heading}
      </h2>
      {/* No standing description. "Record the actual site, times, depth and
          conditions after each dive" restated the field labels one tap below
          it, and the summary line now says what state each dive is in — which
          is the thing a crew at a checkpoint actually needs to know. */}
      <div className="mt-4 space-y-4">{cards}</div>
    </section>
  );
}

// length-ok: over the limit when the rule was set
function ExecutedDiveForm({
  diveNumber,
  plannedSite,
  diveLabel,
  plannedSiteLabel,
  row,
  liveDiveSites,
  catalogSpecies,
  speciesBySite,
  sightingsOn,
  morningReportOn,
  action,
  labels,
  timeZone,
  tripDate,
  tripStartTime,
  multiDay,
  depthUnit,
}: {
  diveNumber: number;
  plannedSite: { id: string; name: string } | null;
  diveLabel: string;
  plannedSiteLabel: string;
  row: { executed: ExecutedDive; actualSite: { id: string; name: string } | null } | undefined;
  liveDiveSites: ReadonlyArray<{ id: string; name: string }>;
  catalogSpecies: ReadonlyArray<{ slug: string; name: string }>;
  speciesBySite: Readonly<Record<string, ReadonlyArray<{ slug: string; name: string }>>>;
  sightingsOn: boolean;
  morningReportOn: boolean;
  action: (
    previous: ExecutedDiveResult | undefined,
    formData: FormData,
  ) => Promise<ExecutedDiveResult>;
  labels: ExecutedDiveLabels;
  timeZone: string;
  tripDate: string;
  tripStartTime: string;
  multiDay: boolean;
  depthUnit: DepthUnit;
}) {
  const [result, formAction] = useActionState(action, undefined);
  // A saved null means staff explicitly recorded that the actual site was
  // unknown; only a missing row gets the planned-site default.
  const executedSite = row ? row.actualSite : plannedSite;
  const [actual, changeSite] = useReducer(executedDiveSiteReducer, {
    siteId: executedSite?.id ?? "",
    siteName: executedSite?.name ?? "",
    reason: row?.executed.planChangeReason ?? "",
    note: row?.executed.planChangeNote ?? "",
  });
  const [initialDepth] = useState(() => {
    const meters = row?.executed.maxDepthMeters ?? null;
    const value =
      meters === null
        ? ""
        : String(Number((depthUnit === "feet" ? metersToFeet(meters) : meters).toFixed(1)));
    return { meters, value, unit: depthUnit, label: labels.maxDepth };
  });
  // An unrelated edit must not round-trip recorded evidence through display precision.
  const [typedDepth, setTypedDepth] = useState<string | null>(null);
  const submittedDepth = typedDepth ?? initialDepth.meters ?? "";
  const submittedUnit = typedDepth === null ? "meters" : initialDepth.unit;
  // **Every species DiveDay carries, this site's own faces first.** The guide
  // is a briefing selection of at most eight reliably-seen animals; the things
  // worth writing down are the ones that are not usually there, so the guide
  // orders the list and never bounds it.
  // Changing the site reorders it and drops nothing, because a sighting is a
  // claim about a moment rather than about a row in the site library.
  const guideSpecies = speciesBySite[actual.siteId] ?? [];
  const guideSlugs = new Set(guideSpecies.map((entry) => entry.slug));
  const speciesOptions = [
    ...catalogSpecies.filter((entry) => guideSlugs.has(entry.slug)),
    ...catalogSpecies.filter((entry) => !guideSlugs.has(entry.slug)),
  ];
  // The two times are what a transposition lands on, so the refusal is wired to
  // both fields as well as stated in the action row — `Field`'s `error` sets
  // `aria-invalid` and `aria-describedby` for a reader who never sees the row.
  const timesError = result?.status === "error" && result.reason === "times_transposed";
  const depthError = result?.status === "error" && result.reason === "depth_out_of_range";
  // A note with no reason above it names the *reason* field, not the note: the fix is choosing one,
  // and the box the divemaster already filled in is correct.
  const planChangeReasonError =
    result?.status === "error" && result.reason === "plan_change_note_without_reason";
  const planChangeNoteError =
    result?.status === "error" && result.reason === "plan_change_note_too_long";

  return (
    <form action={formAction} onReset={(event) => event.preventDefault()} className="px-4 pb-4">
      <input type="hidden" name="diveNumber" value={diveNumber} />
      <input type="hidden" name="maxDepthMeters" value={submittedDepth} />
      <input type="hidden" name="depthUnit" value={submittedUnit} />
      <input type="hidden" name="actualSiteId" value={actual.siteId} />
      <h3 className="font-semibold">{diveLabel}</h3>
      <p className="mt-1 text-sm text-muted">{plannedSiteLabel}</p>
      <FieldGrid columns={2} className="mt-4">
        <Field
          label={labels.actualSite}
          hint={labels.optional}
          below={
            <datalist id={`sites-${diveNumber}`}>
              {liveDiveSites.map((site) => (
                <option key={site.id} value={site.name} />
              ))}
            </datalist>
          }
        >
          <input
            list={`sites-${diveNumber}`}
            value={actual.siteName}
            onChange={(event) => {
              const name = event.target.value;
              const siteId = liveDiveSites.find((candidate) => candidate.name === name)?.id ?? "";
              event.target.setCustomValidity(name && !siteId ? labels.refusals.invalid : "");
              changeSite({ type: "siteTyped", name, siteId, plannedSiteId: plannedSite?.id });
            }}
            className={controlClass}
          />
        </Field>
        {/* **Why the plan changed, beside the site that changed**. Both fields are optional and neither
            gates the save: a crew that moved the boat and said nothing about
            why still has a record saying the site changed, which is the true
            thing. The reason is a code because a diver reads it on their own
            record; the note is free text because nobody but the shop does. */}
        {actual.siteId !== (plannedSite?.id ?? "") ? (
          <>
            <Field
              label={labels.planChangeReason}
              error={
                planChangeReasonError ? labels.refusals.plan_change_note_without_reason : undefined
              }
            >
              <select
                name="planChangeReason"
                value={actual.reason}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next === "" || isOneOf(PLAN_CHANGE_REASONS, next))
                    changeSite({ type: "reasonChosen", reason: next });
                }}
                className={controlClass}
              >
                <option value="">{labels.unknown}</option>
                {PLAN_CHANGE_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {labels.planChangeReasonOptions[reason]}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label={labels.planChangeNote}
              description={labels.planChangeNoteHint}
              hint={labels.optional}
              error={planChangeNoteError ? labels.refusals.plan_change_note_too_long : undefined}
              className="sm:col-span-2"
            >
              <textarea
                name="planChangeNote"
                rows={2}
                maxLength={PLAN_CHANGE_NOTE_MAX}
                value={actual.note}
                onChange={(event) => changeSite({ type: "noteTyped", note: event.target.value })}
                className={textareaClassFor(2)}
              />
            </Field>
          </>
        ) : (
          <>
            <input type="hidden" name="planChangeReason" value={actual.reason} />
            <input type="hidden" name="planChangeNote" value={actual.note} />
          </>
        )}
        <Field
          label={initialDepth.label}
          hint={labels.optional}
          error={depthError ? labels.refusals.depth_out_of_range : undefined}
        >
          <input
            type="number"
            min="0"
            max={maxEnteredDepth(initialDepth.unit)}
            step="0.1"
            value={typedDepth ?? initialDepth.value}
            onChange={(event) => setTypedDepth(event.target.value)}
            className={`${controlClass} tabular-nums`}
          />
        </Field>
        <DiveTimeFields
          row={row?.executed}
          timeZone={timeZone}
          tripDate={tripDate}
          tripStartTime={tripStartTime}
          multiDay={multiDay}
          labels={labels}
          timesError={timesError}
        />
        <Field
          label={labels.visibility}
          hint={labels.optional}
          description={morningReportOn ? labels.onMorningReport : undefined}
        >
          <input
            name="visibility"
            defaultValue={String(row?.executed.observedConditions?.visibility ?? "")}
            className={controlClass}
          />
        </Field>
        <Field
          label={labels.current}
          hint={labels.optional}
          description={morningReportOn ? labels.onMorningReport : undefined}
        >
          <input
            name="current"
            defaultValue={String(row?.executed.observedConditions?.current ?? "")}
            className={controlClass}
          />
        </Field>
        {sightingsOn ? (
          <SpeciesPicker
            options={speciesOptions}
            guide={guideSpecies}
            row={row?.executed}
            labels={labels}
          />
        ) : null}
      </FieldGrid>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel={labels.save} className={buttonClass({ size: "sm" })}>
          {labels.save}
        </SubmitButton>
        {result?.status === "error" ? (
          <FormStatus>{labels.refusals[result.reason]}</FormStatus>
        ) : result?.status === "ok" ? (
          <FormStatus tone="success">{labels.saved}</FormStatus>
        ) : null}
      </div>
    </form>
  );
}
