import { formatReportMoney, type MonthlyReport } from "@/features/reports/reporting";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { MonthFigures } from "./MonthFigures";

/**
 * **The year's money**: net revenue, tax and tips for the departures that have sailed this year,
 * the figures an owner pages ten months to add in January.
 */
export type YearMoney = {
  report: Pick<MonthlyReport, "revenueCents" | "taxCents" | "tipsCents" | "tipCount">;
  currency: string;
  /** Counter money in the year with no tax split out; the line shows when above 0. */
  counterTaxIncludedCents?: number;
};

export function YearMoneyFigures({
  money,
  locale,
  t,
}: {
  money: YearMoney;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <div>
      <MonthFigures
        label={t("reports.year.money.label")}
        columns={3}
        figures={[
          {
            key: "revenue",
            label: t("reports.metrics.revenueLabel"),
            value: formatReportMoney(money.report.revenueCents, money.currency, locale),
            detail: t("reports.year.money.revenueDetail"),
          },
          {
            key: "tax",
            label: t("reports.year.money.taxLabel"),
            value: formatReportMoney(money.report.taxCents, money.currency, locale),
          },
          {
            key: "tips",
            label: t("reports.metrics.tipsLabel"),
            value: formatReportMoney(money.report.tipsCents, money.currency, locale),
            detail: t("reports.year.money.tipsDetail", { count: money.report.tipCount }),
          },
        ]}
      />
      {(money.counterTaxIncludedCents ?? 0) > 0 ? (
        <p className="mt-1 text-sm text-muted sm:text-end">{t("reports.counterTaxIncluded")}</p>
      ) : null}
    </div>
  );
}
