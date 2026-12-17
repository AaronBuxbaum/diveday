import type { MonthMoneyDetail } from "@/features/reports/report-lines";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { buildCsv, type CsvValue } from "@/lib/records/export";
import { BY_LINE_KEYS } from "../_components/MonthMoneyDetail";

/**
 * **The month's report as one tidy table**: the summary, the money by line and the trips under one
 * header row, told apart by `Section`, so a spreadsheet need not be cut apart by hand.
 */
export const MONTH_REPORT_CSV_HEADER = ["Section", "Item", "Date", "Measure", "Value"];

export type MonthReportCsvInput = {
  /** The headline figures, already formatted, in the order the page shows them. */
  summary: [measure: string, value: CsvValue][];
  lines: MonthMoneyDetail["lines"];
  trips: {
    title: string;
    startsAt: Date;
    seatsBooked: number;
    capacity: number;
    fill: string;
    crewAssigned: number;
    waiversSigned: number;
  }[];
};

export function monthReportCsv(
  input: MonthReportCsvInput,
  t: StaffTranslator,
  money: (cents: number) => string,
): string {
  const rows: CsvValue[][] = [
    ...input.summary.map(([measure, value]) => ["Summary", "", "", measure, value]),
    ...input.lines.map(({ line, cents }) => [
      t("reports.byLine.heading"),
      t(BY_LINE_KEYS[line]),
      "",
      "Amount",
      money(cents),
    ]),
    ...input.trips.flatMap((trip) =>
      (
        [
          ["Seats booked", trip.seatsBooked],
          ["Capacity", trip.capacity],
          ["Fill", trip.fill],
          ["Crew assigned", trip.crewAssigned],
          ["Waivers signed", trip.waiversSigned],
        ] as const
      ).map(([measure, value]) => ["Trips", trip.title, trip.startsAt, measure, value]),
    ),
  ];
  return buildCsv(MONTH_REPORT_CSV_HEADER, rows);
}
