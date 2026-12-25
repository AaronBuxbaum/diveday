"use client";

import Link from "next/link";
import { useRef } from "react";
import { buttonClass } from "@/components/ui/button";
import { SummaryCaret } from "@/components/ui/disclosure";
import { controlClass, DateField } from "@/components/ui/form";
import { QueryForm } from "@/components/ui/QueryForm";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/**
 * **The activity log's toolbar**: who, what, and a date range, the way the Orders ledger filters
 * (`OrdersToolbar`). Each control applies when it changes; `QueryForm` keeps it a real GET form
 * that works before hydration and turns the hydrated submit into a router navigation.
 */
const FIELD_CLASS = "min-w-36 flex-1 sm:w-44 sm:flex-none";
/** The From and To pair: a caption column and a box column, one row from `sm` up. */
const DATE_RANGE_CLASS =
  "grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-3 sm:flex sm:w-auto";
const DATE_BOX_CLASS = "min-w-0 sm:w-44";

export function ActivityToolbar({
  personId,
  kind,
  from,
  to,
  people,
  kinds,
  clearHref,
  countLabel,
  activeRange,
}: {
  personId: string;
  kind: string;
  from: string;
  to: string;
  people: ReadonlyArray<{ value: string; label: string }>;
  kinds: ReadonlyArray<{ value: string; label: string }>;
  /** The way back to the whole log, or nothing when no filter is set. */
  clearHref?: string;
  countLabel: string;
  activeRange: string;
}) {
  const t = useStaffTranslations();
  const formRef = useRef<HTMLFormElement>(null);
  const submit = () => formRef.current?.requestSubmit();

  return (
    <QueryForm ref={formRef} className="flex flex-wrap items-center gap-3">
      <div className={FIELD_CLASS}>
        <label className="sr-only" htmlFor="activity-person">
          {t("activity.log.personLabel")}
        </label>
        <Select
          id="activity-person"
          name="personId"
          defaultValue={personId}
          onChange={submit}
          className={controlClass}
        >
          <option value="">{t("activity.log.personAll")}</option>
          {people.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>

      <div className={FIELD_CLASS}>
        <label className="sr-only" htmlFor="activity-kind">
          {t("activity.log.kindLabel")}
        </label>
        <Select
          id="activity-kind"
          name="kind"
          defaultValue={kind}
          onChange={submit}
          className={controlClass}
        >
          <option value="">{t("activity.log.kindAll")}</option>
          {kinds.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>

      <details open={Boolean(from || to)} className="group/filter w-full sm:w-auto">
        <summary className={buttonClass({ variant: "secondary", size: "sm" })}>
          {t("activity.log.filter")}
          <SummaryCaret className="ms-2 size-3 group-open/filter:rotate-90" />
        </summary>
        <div className={`${DATE_RANGE_CLASS} mt-3`}>
          <label className="text-sm text-muted" htmlFor="activity-from">
            {t("activity.log.fromLabel")}
          </label>
          <DateField
            id="activity-from"
            name="from"
            defaultValue={from}
            onChange={submit}
            wrapperClassName={DATE_BOX_CLASS}
          />
          <label className="text-sm text-muted sm:ms-1" htmlFor="activity-to">
            {t("activity.log.toLabel")}
          </label>
          <DateField
            id="activity-to"
            name="to"
            defaultValue={to}
            onChange={submit}
            wrapperClassName={DATE_BOX_CLASS}
          />
        </div>
      </details>
      {activeRange ? <p className="text-sm text-muted">{activeRange}</p> : null}
      {clearHref ? (
        <Link
          href={clearHref}
          scroll={false}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("activity.log.clear")}
        </Link>
      ) : null}

      <p className="ms-auto text-sm text-muted tabular-nums">{countLabel}</p>
    </QueryForm>
  );
}
