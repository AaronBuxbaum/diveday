"use client";

import { useActionState, useReducer, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid, FormStatus, textareaClassFor } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { ExecutedDive } from "@/db/schema";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isOneOf } from "@/lib/platform/is-one-of";
import { type DepthUnit, maxEnteredDepth, metersToFeet } from "@/lib/sites/depth-units";
import { PLAN_CHANGE_NOTE_MAX, PLAN_CHANGE_REASONS } from "@/lib/trips/plan-change";
import type { ExecutedDiveResult } from "../actions";
import { DiveTimeFields } from "./DiveTimeFields";
import { EXECUTED_DIVE_REFUSAL_KEYS } from "./executed-dive-refusals";
import {
  type ExecutedDiveSite,
  type ExecutedDiveSiteEvent,
  executedDiveSiteReducer,
} from "./executed-dive-site";
import { SpeciesPicker } from "./SpeciesPicker";

type Site = { id: string; name: string };
type ChangeSite = (event: ExecutedDiveSiteEvent) => void;
type Species = { slug: string; name: string };

/**
 * **Every species DiveDay carries, this site's own faces first.** The guide is a briefing selection
 * of at most eight reliably-seen animals; the things worth writing down are the ones that are not
 * usually there, so the guide orders the list and never bounds it. Changing the site reorders it
 * and drops nothing, because a sighting is a claim about a moment rather than about a row in the
 * site library.
 */
function guideFirst(catalog: readonly Species[], guide: readonly Species[]): Species[] {
  const guideSlugs = new Set(guide.map((entry) => entry.slug));
  return [
    ...catalog.filter((entry) => guideSlugs.has(entry.slug)),
    ...catalog.filter((entry) => !guideSlugs.has(entry.slug)),
  ];
}

/** Why the boat did not dive the plan, and the shop's own note on it. */
function PlanChangeFields({
  actual,
  changeSite,
  result,
}: {
  actual: ExecutedDiveSite;
  changeSite: ChangeSite;
  result: ExecutedDiveResult | undefined;
}) {
  const t = useStaffTranslations();
  // A note with no reason above it names the *reason* field, not the note: the fix is choosing one,
  // and the box the divemaster already filled in is correct.
  const planChangeReasonError =
    result?.status === "error" && result.reason === "plan_change_note_without_reason";
  const planChangeNoteError =
    result?.status === "error" && result.reason === "plan_change_note_too_long";

  return (
    <>
      <Field
        label={t("manifest.planChange.reasonLabel")}
        error={
          planChangeReasonError
            ? t(EXECUTED_DIVE_REFUSAL_KEYS.plan_change_note_without_reason)
            : undefined
        }
      >
        <Select
          name="planChangeReason"
          value={actual.reason}
          onChange={(event) => {
            const next = event.target.value;
            if (next === "" || isOneOf(PLAN_CHANGE_REASONS, next))
              changeSite({ type: "reasonChosen", reason: next });
          }}
          className={controlClass}
        >
          <option value="">{t("manifest.executedDive.unknown")}</option>
          {PLAN_CHANGE_REASONS.map((reason) => (
            <option key={reason} value={reason}>
              {t(`manifest.planChange.reason.${reason}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label={t("manifest.planChange.noteLabel")}
        description={t("manifest.planChange.noteHint")}
        hint={t("manifest.executedDive.optional")}
        error={
          planChangeNoteError ? t(EXECUTED_DIVE_REFUSAL_KEYS.plan_change_note_too_long) : undefined
        }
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
  );
}

/** The site the boat dived, named from the shop's live list or left empty. */
function ActualSiteField({
  diveNumber,
  plannedSite,
  liveDiveSites,
  actual,
  changeSite,
}: {
  diveNumber: number;
  plannedSite: Site | null;
  liveDiveSites: readonly Site[];
  actual: ExecutedDiveSite;
  changeSite: ChangeSite;
}) {
  const t = useStaffTranslations();
  return (
    <Field
      label={t("manifest.executedDive.actualSite")}
      hint={t("manifest.executedDive.optional")}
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
          event.target.setCustomValidity(
            name && !siteId ? t(EXECUTED_DIVE_REFUSAL_KEYS.invalid) : "",
          );
          changeSite({ type: "siteTyped", name, siteId, plannedSiteId: plannedSite?.id });
        }}
        className={controlClass}
      />
    </Field>
  );
}

function ConditionFields({
  row,
  morningReportOn,
}: {
  row: ExecutedDive | undefined;
  morningReportOn: boolean;
}) {
  const t = useStaffTranslations();
  return (
    <>
      <Field
        label={t("manifest.executedDive.visibility")}
        hint={t("manifest.executedDive.optional")}
        description={morningReportOn ? t("manifest.executedDive.onMorningReport") : undefined}
      >
        <input
          name="visibility"
          defaultValue={String(row?.observedConditions?.visibility ?? "")}
          className={controlClass}
        />
      </Field>
      <Field
        label={t("manifest.executedDive.current")}
        hint={t("manifest.executedDive.optional")}
        description={morningReportOn ? t("manifest.executedDive.onMorningReport") : undefined}
      >
        <input
          name="current"
          defaultValue={String(row?.observedConditions?.current ?? "")}
          className={controlClass}
        />
      </Field>
    </>
  );
}

export function ExecutedDiveForm({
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
  timeZone: string;
  tripDate: string;
  tripStartTime: string;
  multiDay: boolean;
  depthUnit: DepthUnit;
}) {
  const t = useStaffTranslations();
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
    return { meters, value, unit: depthUnit };
  });
  // An unrelated edit must not round-trip recorded evidence through display precision.
  const [typedDepth, setTypedDepth] = useState<string | null>(null);
  const submittedDepth = typedDepth ?? initialDepth.meters ?? "";
  const submittedUnit = typedDepth === null ? "meters" : initialDepth.unit;
  const guideSpecies = speciesBySite[actual.siteId] ?? [];
  // The two times are what a transposition lands on, so the refusal is wired to
  // both fields as well as stated in the action row — `Field`'s `error` sets
  // `aria-invalid` and `aria-describedby` for a reader who never sees the row.
  const timesError = result?.status === "error" && result.reason === "times_transposed";
  const depthError = result?.status === "error" && result.reason === "depth_out_of_range";

  return (
    <form action={formAction} onReset={(event) => event.preventDefault()} className="px-4 pb-4">
      <input type="hidden" name="diveNumber" value={diveNumber} />
      <input type="hidden" name="maxDepthMeters" value={submittedDepth} />
      <input type="hidden" name="depthUnit" value={submittedUnit} />
      <input type="hidden" name="actualSiteId" value={actual.siteId} />
      <h3 className="font-semibold">{diveLabel}</h3>
      <p className="mt-1 text-sm text-muted">{plannedSiteLabel}</p>
      <FieldGrid columns={2} className="mt-4">
        <ActualSiteField {...{ diveNumber, plannedSite, liveDiveSites, actual, changeSite }} />
        {/* **Why the plan changed, beside the site that changed**. Both fields are optional and neither
            gates the save: a crew that moved the boat and said nothing about
            why still has a record saying the site changed, which is the true
            thing. The reason is a code because a diver reads it on their own
            record; the note is free text because nobody but the shop does. */}
        {actual.siteId !== (plannedSite?.id ?? "") ? (
          <PlanChangeFields actual={actual} changeSite={changeSite} result={result} />
        ) : (
          <>
            <input type="hidden" name="planChangeReason" value={actual.reason} />
            <input type="hidden" name="planChangeNote" value={actual.note} />
          </>
        )}
        <Field
          label={t("manifest.executedDive.maxDepth", {
            unit: initialDepth.unit === "feet" ? "ft" : "m",
          })}
          hint={t("manifest.executedDive.optional")}
          error={depthError ? t(EXECUTED_DIVE_REFUSAL_KEYS.depth_out_of_range) : undefined}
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
          timesError={timesError}
        />
        <ConditionFields row={row?.executed} morningReportOn={morningReportOn} />
        {sightingsOn ? (
          <SpeciesPicker
            options={guideFirst(catalogSpecies, guideSpecies)}
            guide={guideSpecies}
            row={row?.executed}
          />
        ) : null}
      </FieldGrid>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <SubmitButton
          pendingLabel={t("manifest.executedDive.save")}
          className={buttonClass({ size: "sm" })}
        >
          {t("manifest.executedDive.save")}
        </SubmitButton>
        {result?.status === "error" ? (
          <FormStatus>{t(EXECUTED_DIVE_REFUSAL_KEYS[result.reason])}</FormStatus>
        ) : result?.status === "ok" ? (
          <FormStatus tone="success">{t("manifest.executedDive.saved")}</FormStatus>
        ) : null}
      </div>
    </form>
  );
}
