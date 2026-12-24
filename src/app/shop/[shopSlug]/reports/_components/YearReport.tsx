import type { ShopYearCell, ShopYearSummary } from "@/features/reports/shop-year";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatMonthDay, monthNames, shortMonthNames } from "@/lib/time/format";
import { MonthFigures } from "./MonthFigures";
import { StripLegend } from "./StripLegend";
import { type YearMoney, YearMoneyFigures } from "./YearMoneyFigures";
import { YearSites } from "./YearSites";
import { YearStrip } from "./YearStrip";
import { yearFigures } from "./year-figures";

/**
 * **The shop's year**: the log read from far enough
 * away. The printed card this data draws leaves the shop, so the figure a shop would least like a
 * stranger to read is absent from the read itself rather than filtered out at the last surface —
 * see `getShopYear` in `src/features/reports/reporting/store.ts`.
 */
export function YearReport({
  year,
  lastYear,
  lines = [],
  money,
  locale,
  shopSlug,
  t,
}: {
  year: ShopYearSummary;
  /** Last year's figure under this year's, already worded ("291 by this date in 2025"). */
  lastYear?: { divers?: string; boats?: string };
  /** Quiet lines under the figures: the weather days, the cards issued here. */
  lines?: readonly string[];
  money?: YearMoney;
  locale: string;
  shopSlug: string;
  t: StaffTranslator;
}) {
  const months = monthNames(locale);
  const monthMarkers = monthMarkersFor(year.strip, shortMonthNames(locale)).map((marker) => ({
    ...marker,
    href: `${shopPath(shopSlug, "reports")}?month=${marker.key}`,
  }));
  // The day without its year: the page's own header already names the year,
  // and "Jun 22, 2026" inside a sentence about 2026 says it twice.
  const busiestDayLabel = year.busiestDay
    ? formatMonthDay(
        Number(year.busiestDay.day.slice(5, 7)),
        Number(year.busiestDay.day.slice(8, 10)),
        locale,
      )
    : null;
  const quietestMonthLabel = year.quietestMonth
    ? (months[year.quietestMonth.month - 1] ?? "")
    : null;

  return (
    <>
      <p className="mt-2 max-w-3xl text-lg leading-8">
        {t("reports.year.sentence", {
          divers: year.divers,
          boats: year.boatsOut,
          sites: year.siteCount,
        })}
        {busiestDayLabel ? ` ${t("reports.year.busiest", { day: busiestDayLabel })}` : ""}
        {quietestMonthLabel ? ` ${t("reports.year.quietest", { month: quietestMonthLabel })}` : ""}
      </p>

      {lines.length > 0 ? (
        <ul data-year-lines="" className="mt-3 space-y-1 text-sm text-muted tabular-nums">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}

      <div className="mt-8 space-y-10">
        <section aria-label={t("reports.year.stripLabel")}>
          <YearStrip
            cells={year.strip}
            months={monthMarkers}
            titles={{ t, locale, firstDay: year.firstDay }}
          />
          <StripLegend t={t} />
        </section>

        <MonthFigures
          label={t("reports.year.numbersLabel")}
          figures={yearFigures(year, { busiestDayLabel, quietestMonthLabel, lastYear, t })}
          columns={4}
        />

        {money ? <YearMoneyFigures money={money} locale={locale} t={t} /> : null}
        <YearSites year={year} shopSlug={shopSlug} t={t} />
      </div>
    </>
  );
}

/** Which column each month starts in, for the markers above the strip. */
function monthMarkersFor(
  cells: ShopYearCell[],
  months: string[],
): { key: string; label: string; column: number }[] {
  const markers: { key: string; label: string; column: number }[] = [];
  let seen = "";
  cells.forEach((cell, index) => {
    if (cell.day === null) return;
    const month = cell.day.slice(0, 7);
    if (month === seen) return;
    seen = month;
    markers.push({
      key: month,
      label: months[Number(month.slice(5, 7)) - 1] ?? "",
      column: Math.floor(index / 7) + 1,
    });
  });
  return markers;
}
