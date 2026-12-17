import {
  formatPercent,
  formatPercentChange,
  formatPointsChange,
  formatReportMoney,
  hasComparableBaseline,
  type MonthComparison,
  type MonthlyReport,
} from "@/features/reports/reporting";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatMoneyCents } from "@/lib/time/format";
import type { MonthFigure } from "./MonthFigures";

/**
 * **The month's five figures, and the baseline line under each** — moved out of the page whole so
 * the route stays thin.
 */
export function monthFigureList({
  report,
  baselineReport,
  comparison,
  baselineMonthLabel,
  toDateDay,
  currency,
  locale,
  t,
}: {
  report: MonthlyReport;
  baselineReport: MonthlyReport | null;
  comparison: MonthComparison | null;
  baselineMonthLabel: string | null;
  /** "October 14" while the month is under way against last year; otherwise null. */
  toDateDay: string | null;
  currency: string;
  locale: string;
  t: StaffTranslator;
}): MonthFigure[] {
  // **No line against nothing**: "vs $0 in October 2025" compares a month to one that had none of
  // the thing, which reads as a bug.
  function comparisonLine(trend: string | null, baselineText: string): string | undefined {
    if (!comparison || !baselineMonthLabel) return undefined;
    const values = {
      trend: trend ? `${trend} ` : "",
      baseline: baselineText,
      month: baselineMonthLabel,
    };
    if (comparison.kind === "yearAgo" && toDateDay) {
      return t("reports.comparison.yearAgoToDate", { ...values, day: toDateDay });
    }
    return t(
      comparison.kind === "yearAgo"
        ? "reports.comparison.yearAgo"
        : "reports.comparison.previousMonthFallback",
      values,
    );
  }
  const moneyLine = (key: "revenueCents" | "tipsCents") =>
    comparison && hasComparableBaseline(comparison[key])
      ? comparisonLine(
          comparison[key].percentChange !== null
            ? formatPercentChange(comparison[key].percentChange)
            : null,
          formatReportMoney(baselineReport?.[key] ?? 0, currency, locale),
        )
      : undefined;
  const bookingsComparison =
    comparison && hasComparableBaseline(comparison.seatsBooked)
      ? comparisonLine(
          comparison.seatsBooked.percentChange !== null
            ? formatPercentChange(comparison.seatsBooked.percentChange)
            : null,
          String(comparison.seatsBooked.baseline),
        )
      : undefined;
  // Ratio cards need their own baseline to exist too, not merely a comparison month with a report —
  // a baseline month with zero seats offered has nothing to measure fill against, and that absence
  // must stay absent rather than render as a manufactured "0%" (docs/design/principles.md).
  const ratioLine = (key: "fillRate") => {
    const ratio = comparison?.[key];
    return ratio && ratio.baseline !== null
      ? comparisonLine(
          ratio.pointsChange !== null ? formatPointsChange(ratio.pointsChange) : null,
          formatPercent(ratio.baseline),
        )
      : undefined;
  };

  // The five figures, in reading order: one number, one label, one optional delta line each.
  return [
    {
      key: "revenue",
      label: t("reports.metrics.revenueLabel"),
      value: formatReportMoney(report.revenueCents, currency, locale),
      comparison: moneyLine("revenueCents"),
    },
    {
      key: "billed",
      label: t("reports.metrics.billedLabel"),
      value: formatReportMoney(report.billedCents, currency, locale),
    },
    {
      key: "collected",
      label: t("reports.metrics.collectedLabel"),
      value: formatReportMoney(report.collectedCents, currency, locale),
    },
    {
      key: "tips",
      label: t("reports.metrics.tipsLabel"),
      value: formatMoneyCents(report.tipsCents, currency, locale),
      comparison: moneyLine("tipsCents"),
    },
    {
      key: "seats",
      label: t("reports.metrics.bookingsLabel"),
      value: String(report.seatsBooked),
      comparison: bookingsComparison,
    },
    {
      key: "fill",
      label: t("reports.metrics.seatFillLabel"),
      value: formatPercent(report.fillRate),
      comparison: ratioLine("fillRate"),
    },
  ];
}

/**
 * **The basis caption, once under the tile row**: net revenue is anchored to the month's
 * departures, and "Money in, by line" below it to the day money was paid, so the two totals differ
 * and the row says which it is.
 */
export function monthFigureBasis({
  report,
  currency,
  locale,
  t,
}: {
  report: MonthlyReport;
  currency: string;
  locale: string;
  t: StaffTranslator;
}): string {
  const counter =
    report.counterCents !== 0 ? formatReportMoney(report.counterCents, currency, locale) : null;
  const importedDetail =
    report.importedFinancialRecordCount > 0
      ? t("reports.metrics.revenueDetailWithImported", {
          count: report.importedFinancialRecordCount,
          payments: formatReportMoney(report.importedPaymentCents, currency, locale),
          refunds: formatReportMoney(report.importedRefundCents, currency, locale),
        })
      : null;
  if (importedDetail) {
    return counter
      ? `${importedDetail} ${t("reports.metrics.revenueCounter", { amount: counter })}`
      : importedDetail;
  }
  return counter
    ? t("reports.metrics.revenueBasisWithCounter", { amount: counter })
    : t("reports.metrics.revenueBasis");
}
