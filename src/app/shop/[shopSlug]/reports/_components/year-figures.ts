import type { ShopYearSummary } from "@/features/reports/shop-year";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { MonthFigure } from "./MonthFigures";

/** The four figures, in reading order. */
export function yearFigures(
  year: ShopYearSummary,
  {
    busiestDayLabel,
    quietestMonthLabel,
    lastYear,
    t,
  }: {
    busiestDayLabel: string | null;
    quietestMonthLabel: string | null;
    lastYear?: { divers?: string; boats?: string };
    t: StaffTranslator;
  },
): MonthFigure[] {
  return [
    {
      key: "divers",
      label: t("reports.year.figures.diversLabel"),
      value: String(year.divers),
      detail: t("reports.year.figures.diversDetail", { count: year.daysAtSea }),
      comparison: lastYear?.divers,
    },
    {
      key: "boats",
      label: t("reports.year.figures.boatsLabel"),
      value: String(year.boatsOut),
      // A shop that names no hull on its departures still went to sea; the figure says so and the
      // line under it stays empty rather than inventing a boat.
      detail:
        year.boats.length > 0
          ? year.boats
              .map((boat) =>
                t("reports.year.figures.boatDays", { name: boat.name, count: boat.days }),
              )
              .join(" · ")
          : undefined,
      comparison: lastYear?.boats,
    },
    {
      key: "busiest",
      label: t("reports.year.figures.busiestLabel"),
      value: String(year.busiestDay?.divers ?? 0),
      detail:
        busiestDayLabel && year.busiestDay
          ? t("reports.year.figures.busiestDetail", {
              day: busiestDayLabel,
              count: year.busiestDay.boats,
            })
          : undefined,
    },
    {
      key: "quietest",
      label: t("reports.year.figures.quietestLabel"),
      // Before a month has finished there is no quietest one, and the figure
      // says nothing rather than naming the month that is still running.
      value: year.quietestMonth ? String(year.quietestMonth.divers) : "—",
      detail:
        quietestMonthLabel && year.quietestMonth
          ? t("reports.year.figures.quietestDetail", {
              month: quietestMonthLabel,
              count: year.quietestMonth.boats,
            })
          : undefined,
    },
  ];
}
