"use client";

import { TripDiveFields } from "@/app/shop/[shopSlug]/_components/TripDiveFields";
import { INSET_NOTE_BOX } from "@/components/ui/card";
import { ChoiceRow, controlClass, Field } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { maxPlannedDives } from "@/lib/trips/trip-dive-limits";
import { GROUP_FRAME } from "./add-panel-groups";
import type { BuilderInitialSite, BuilderOptions, BuilderPattern } from "./builder-types";
import type { useAddPanel } from "./use-add-panel";

type AddPanelState = ReturnType<typeof useAddPanel>;

/** How many dives the short form plans; the long form counts them in the dive plan. */
export function DiveCountField({
  panel: { expanded, courseId, plannedDives, setPlannedDives },
}: {
  panel: AddPanelState;
}) {
  const t = useStaffTranslations();
  return (
    <Field label={t("schedule.builder.dives")} className={expanded ? "hidden" : undefined}>
      <input
        name="plannedDives"
        type="number"
        required={!expanded}
        disabled={expanded}
        min={1}
        max={maxPlannedDives(courseId !== "")}
        value={Math.min(plannedDives, maxPlannedDives(courseId !== ""))}
        onChange={(event) => setPlannedDives(Number(event.target.value))}
        className={`${controlClass} tabular-nums`}
      />
    </Field>
  );
}

export function SelfGuidedChoice({ panel: { expanded, courseId } }: { panel: AddPanelState }) {
  const t = useStaffTranslations();
  return (
    <div
      className={`grid min-w-0 sm:row-span-2 sm:grid-rows-subgrid sm:gap-y-1 ${expanded && courseId === "" ? "" : "hidden"}`}
    >
      <ChoiceRow
        type="checkbox"
        name="selfGuided"
        value="true"
        disabled={!expanded || courseId !== ""}
        className="self-start text-sm font-medium sm:row-start-2"
      >
        <span className="block">{t("schedule.builder.selfGuidedLabel")}</span>
        <span className="block text-xs font-normal text-muted">
          {t("schedule.builder.selfGuidedHint")}
        </span>
      </ChoiceRow>
    </div>
  );
}

/** The short form's one site, described by its tide; the long form names a site per dive. */
export function DiveSiteSelect({
  panel: { expanded, diveSiteId, setDiveSiteId, tideLine },
  options,
  initialSite,
}: {
  panel: AddPanelState;
  options: BuilderOptions | null;
  initialSite: BuilderInitialSite | null | undefined;
}) {
  const t = useStaffTranslations();
  return (
    <Field
      label={t("schedule.builder.diveSite")}
      hint={t("schedule.builder.optional")}
      description={tideLine}
      className={expanded ? "hidden" : undefined}
    >
      <Select
        name="diveSiteId"
        value={diveSiteId}
        disabled={expanded}
        onChange={(event) => setDiveSiteId(event.target.value)}
        aria-busy={options === null ? true : undefined}
        className={`${controlClass}${options === null ? " animate-pulse" : ""}`}
      >
        <option value="">{t("schedule.builder.decideLater")}</option>
        {initialSite && options === null ? (
          <option value={initialSite.id}>{initialSite.name}</option>
        ) : null}
        {(options?.diveSites ?? []).map((site) => (
          <option key={site.id} value={site.id}>
            {site.title}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function DivePlan({
  panel,
  diveSites,
}: {
  panel: AddPanelState;
  diveSites: BuilderOptions["diveSites"];
}) {
  const { expanded, courseId, plannedDives, setPlannedDives, setDiveSiteId, tideLine } = panel;
  const { diveSeed } = panel;
  if (diveSeed === null) return null;
  return (
    <TripDiveFields
      diveSites={diveSites.map((site) => ({
        id: site.id,
        name: site.title,
      }))}
      count={plannedDives}
      maxDives={maxPlannedDives(courseId !== "")}
      initialDives={[
        {
          title: null,
          diveSiteId: diveSeed.siteId || null,
          description: null,
          // A brand-new departure states no legs, so every one of them
          // reads the shop's own ride out until somebody types otherwise.
          travelMinutes: null,
        },
      ]}
      disabled={!expanded}
      onCountChange={setPlannedDives}
      onFirstDiveSiteChange={setDiveSiteId}
      firstDiveSiteDescription={tideLine}
      frameClassName={GROUP_FRAME}
    />
  );
}

/** The weekday's second departure, added with this one when ticked. */
export function AlsoUsualChoice({ alsoUsual }: { alsoUsual: BuilderPattern["alsoUsual"] }) {
  const t = useStaffTranslations();
  if (!alsoUsual) return null;
  return (
    <ChoiceRow
      type="checkbox"
      name="alsoUsualStart"
      value={alsoUsual.startTime}
      // The pattern line's box: the two sunken lines in this panel share one inset.
      className={`${INSET_NOTE_BOX} bg-surface-sunken`}
    >
      <span className="block">
        {t(
          alsoUsual.title
            ? "schedule.builder.patternAlsoUsual"
            : "schedule.builder.patternAlsoUsualUntitled",
          {
            time: alsoUsual.timeLabel,
            title: alsoUsual.title ?? "",
            count: alsoUsual.days,
          },
        )}
      </span>
      <span className="block font-medium">{t("schedule.builder.patternAddAlso")}</span>
    </ChoiceRow>
  );
}
