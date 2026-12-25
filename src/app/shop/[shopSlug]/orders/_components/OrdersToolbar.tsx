"use client";

import Link from "next/link";
import { type InputEvent, useRef } from "react";
import { buttonClass } from "@/components/ui/button";
import { controlClass, DateField } from "@/components/ui/form";
import { QueryForm } from "@/components/ui/QueryForm";
import { Select } from "@/components/ui/Select";
import { SearchField } from "@/components/ui/search-field";
import { useDebouncedCall } from "@/components/use-debounced-call";
import { useHydrated } from "@/components/use-hydrated";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/**
 * **The ledger's toolbar** — ADR 20260827-clearwater-surface-language,
 * decision 7: "the five-control filter card demotes to a toolbar — one search
 * field, two quiet selects".
 *
 * What it replaces was a bordered card holding a four-column `FieldGrid`
 * (status, diver, range, from, to) with an Apply button and a Clear link — a
 * panel as tall as five orders, sitting above the orders, on a page whose
 * subject is the orders. The date pair is the one control that stays
 * conditional: it renders only on a custom range, which is either what a
 * Reports link arrived with or what the reader just chose, so the resting
 * toolbar is three controls and a count.
 *
 * **Apply-on-change, and therefore no Apply button.** A select applies when it
 * changes; the search box applies after a short pause, the same 300ms the
 * counter's search uses so a fast typist is not navigating per keystroke.
 * `QueryForm` keeps this a real GET form — a submit landing before hydration
 * still works — and turns the hydrated submit into a router navigation, which
 * is what stops a filter tap throwing the reader back to the top of the page
 * (`e2e/scroll-preservation.spec.ts`).
 *
 * The labels are `sr-only`: each control states its own current value ("All
 * statuses", "Last 90 days"), so a visible caption above it would be the
 * caption restating its heading that copy-restraint deletes — but the
 * accessible name is not the sighted reader's convenience and stays.
 */
/** How long the search box waits after the last keystroke before it applies. */
const SEARCH_DEBOUNCE_MS = 300;

/** One control's box. */
const FIELD_CLASS = "min-w-36 flex-1 sm:w-44 sm:flex-none";

export function OrdersToolbar({
  q,
  status,
  range,
  from,
  to,
  personId,
  tripId,
  clearHref,
  statuses,
  recentDays,
  total,
}: {
  q: string;
  status: string;
  /** `recent` · `all` · `custom` — authoritative, and what decides the date pair. */
  range: "recent" | "all" | "custom";
  from: string;
  to: string;
  /**
   * The two filters that arrive from a link rather than from a control here — the diver record's
   * and the trip pulse's.
   */
  personId?: string;
  tripId?: string;
  /** The way back out, or nothing when there is no filter to drop. */
  clearHref?: string;
  statuses: ReadonlyArray<{ value: string; label: string }>;
  recentDays: number;
  total: number;
}) {
  const t = useStaffTranslations();
  const formRef = useRef<HTMLFormElement>(null);
  const search = useDebouncedCall(SEARCH_DEBOUNCE_MS);
  const hydrated = useHydrated();

  const submit = () => formRef.current?.requestSubmit();

  function applySearchOnInput(event: InputEvent<HTMLInputElement>) {
    search.cancel();
    const value = event.currentTarget.value.trim();
    if (value === q) return;
    search.call(submit);
  }

  return (
    <QueryForm
      ref={formRef}
      onSubmitCapture={search.cancel}
      className="mt-6 flex flex-wrap items-center gap-3"
    >
      {personId ? <input type="hidden" name="personId" value={personId} /> : null}
      {tripId ? <input type="hidden" name="tripId" value={tripId} /> : null}

      <SearchField
        id="orders-search"
        name="q"
        label={t("orders.index.filters.searchLabel")}
        defaultValue={q}
        placeholder={t("orders.index.filters.searchPlaceholder")}
        onInput={applySearchOnInput}
        // The e2e suite waits on this before relying on type-to-apply — the
        // deterministic signal that the handler above is live.
        data-hydrated={hydrated ? "true" : undefined}
        className="w-full sm:w-80"
      />

      <div className={FIELD_CLASS}>
        <label className="sr-only" htmlFor="orders-status">
          {t("orders.index.filters.statusLabel")}
        </label>
        <Select
          id="orders-status"
          name="status"
          defaultValue={status}
          onChange={submit}
          className={controlClass}
        >
          <option value="">{t("orders.index.filters.statusAll")}</option>
          {statuses.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>

      <div className={FIELD_CLASS}>
        <label className="sr-only" htmlFor="orders-range">
          {t("orders.index.filters.rangeLabel")}
        </label>
        <Select
          id="orders-range"
          name="range"
          defaultValue={range}
          onChange={submit}
          className={controlClass}
        >
          <option value="recent">
            {t("orders.index.filters.rangeRecent", { days: recentDays })}
          </option>
          <option value="all">{t("orders.index.filters.rangeAll")}</option>
          <option value="custom">{t("orders.index.filters.rangeCustom")}</option>
        </Select>
      </div>

      {range === "custom" ? (
        <>
          <div className={FIELD_CLASS}>
            <label className="sr-only" htmlFor="orders-from">
              {t("orders.index.filters.fromLabel")}
            </label>
            <DateField id="orders-from" name="from" defaultValue={from} onChange={submit} />
          </div>
          <div className={FIELD_CLASS}>
            <label className="sr-only" htmlFor="orders-to">
              {t("orders.index.filters.toLabel")}
            </label>
            <DateField id="orders-to" name="to" defaultValue={to} onChange={submit} />
          </div>
        </>
      ) : null}

      {clearHref ? (
        <Link
          href={clearHref}
          scroll={false}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("orders.index.filters.clear")}
        </Link>
      ) : null}

      <p className="ms-auto text-sm text-muted tabular-nums">
        {t("orders.index.pagination.total", { count: total })}
      </p>
    </QueryForm>
  );
}
