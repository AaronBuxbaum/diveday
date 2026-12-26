"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useId, useRef, useState } from "react";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { ChoiceRow, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { QueryForm } from "@/components/ui/QueryForm";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useHydrated } from "@/components/use-hydrated";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { SchedulePartySize } from "./SchedulePartySize";

/**
 * The schedule's filters, behind one word. A `<noscript>` fallback would be unreachable: a
 * scripting-disabled browser never relocates this page out of its hidden streaming div (ADR
 * 20260812-javascript-is-required). The cost is small: a tap landing in the beat before hydration
 * does nothing yet.
 */
export function ScheduleFilters({
  month,
  partySize = null,
  lens,
  tripTypeFilter,
  hasSpaceFilter,
  canDiveFilter,
  hideAboveFilter,
  canDiveLevels,
  chips = null,
}: {
  month: string | null;
  partySize?: number | null;
  /** The lens the reader is looking through, or null. */
  lens: string | null;
  tripTypeFilter: string | null;
  hasSpaceFilter: boolean;
  /** The level the reader has stated, or null for unsaid. */
  canDiveFilter: string | null;
  hideAboveFilter: boolean;
  /** The levels a diver may state, in ladder order. */
  canDiveLevels: readonly CertificationLevel[];
  /** The shop's lens chips, which lead the row. */
  chips?: ReactNode;
}) {
  const t = useTranslations("schedule.filters");
  const levelName = useTranslations("course.certificationLevels");
  const panelId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const hydrated = useHydrated();
  // Seeded from the URL, then owned by the reader.
  const [open, setOpen] = useState(
    Boolean(
      partySize !== null || tripTypeFilter || hasSpaceFilter || canDiveFilter || hideAboveFilter,
    ),
  );
  const submit = () => formRef.current?.requestSubmit();
  const statedLevel = canDiveLevels.find((level) => level === canDiveFilter);
  const activeSummary = [
    partySize !== null ? `${t("partySize")} ${partySize}` : null,
    tripTypeFilter === "course" ? t("course") : tripTypeFilter === "fun_dive" ? t("funDive") : null,
    hasSpaceFilter ? t("hasSpace") : null,
    statedLevel ? levelName(statedLevel) : null,
    hideAboveFilter ? t("hideAboveLevel") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <QueryForm ref={formRef} className="mb-6">
      {month ? <input type="hidden" name="month" value={month} /> : null}
      {lens ? <input type="hidden" name="lens" value={lens} /> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {chips ? (
          <div
            id={`${panelId}-chips`}
            className="min-w-0 max-w-full max-sm:order-first max-sm:w-full"
          >
            {chips}
          </div>
        ) : null}
        <TapButton
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((was) => !was)}
          className="group/filters inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm font-medium text-muted transition-brand hover:text-primary focus-visible:focus-ring"
        >
          {t("disclosure")}
          <DisclosureCaret
            direction="down"
            className="size-4 group-aria-expanded/filters:rotate-180"
          />
        </TapButton>
        {!open && activeSummary ? (
          <span className="min-w-0 text-sm text-muted sm:hidden">{activeSummary}</span>
        ) : null}
      </div>
      <div id={panelId} hidden={!open} className="mt-3">
        <div className="mt-3 flex flex-wrap items-end gap-3 max-sm:flex-col max-sm:items-stretch">
          <FieldGrid columns={1} className="min-w-40">
            <Field label={t("tripType")}>
              <Select
                name="tripType"
                defaultValue={tripTypeFilter ?? ""}
                onChange={submit}
                // The e2e suite waits on this before relying on change-to-submit —
                // the deterministic signal that the auto-apply handlers are live.
                data-hydrated={hydrated ? "true" : undefined}
                className={controlClass}
              >
                <option value="">{t("allTrips")}</option>
                <option value="fun_dive">{t("funDive")}</option>
                <option value="course">{t("course")}</option>
              </Select>
            </Field>
          </FieldGrid>
          <FieldGrid columns={1} className="min-w-44">
            <Field label={t("canDive")}>
              <Select
                name="canDive"
                defaultValue={canDiveFilter ?? ""}
                onChange={submit}
                className={controlClass}
              >
                <option value="">{t("canDiveUnsaid")}</option>
                {canDiveLevels.map((level) => (
                  <option key={level} value={level}>
                    {levelName(level)}
                  </option>
                ))}
              </Select>
            </Field>
          </FieldGrid>
          <SchedulePartySize value={partySize} submit={submit} />
          {canDiveFilter ? (
            <ChoiceRow
              type="checkbox"
              name="hideAbove"
              value="1"
              defaultChecked={hideAboveFilter}
              onChange={submit}
              className="text-sm"
            >
              {t("hideAboveLevel")}
            </ChoiceRow>
          ) : null}
        </div>
      </div>
    </QueryForm>
  );
}
