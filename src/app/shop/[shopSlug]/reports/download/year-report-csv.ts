import { formatPercent, type MonthlyReport } from "@/features/reports/reporting";
import { buildCsv } from "@/lib/records/export";
import { type MonthRef, monthKey } from "@/lib/time/calendar";

const HEADER = [
  "Month",
  "Net revenue",
  "Tax collected",
  "Tips",
  "Bookings",
  "Seats offered",
  "Seat fill",
];

/**
 * **The year as twelve month rows**: the tax-year total an owner used to build by paging ten months
 * and adding.
 */
export function yearReportCsv(
  months: readonly { month: MonthRef; report: MonthlyReport }[],
  money: (cents: number) => string,
): string {
  const sum = (pick: (report: MonthlyReport) => number) =>
    months.reduce((total, { report }) => total + pick(report), 0);
  const booked = sum((report) => report.seatsBooked);
  const offered = sum((report) => report.seatsOffered);
  return buildCsv(HEADER, [
    ...months.map(({ month, report }) => [
      monthKey(month),
      money(report.revenueCents),
      money(report.taxCents),
      money(report.tipsCents),
      report.seatsBooked,
      report.seatsOffered,
      formatPercent(report.fillRate),
    ]),
    [
      "Total",
      money(sum((report) => report.revenueCents)),
      money(sum((report) => report.taxCents)),
      money(sum((report) => report.tipsCents)),
      booked,
      offered,
      formatPercent(offered > 0 ? booked / offered : null),
    ],
  ]);
}
