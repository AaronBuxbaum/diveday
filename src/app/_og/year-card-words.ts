import type { ShopYearSummary } from "@/features/reports/shop-year";
import type { DiverTranslator } from "@/i18n/messages";
import { formatMonthDay, monthNames } from "@/lib/time/format";

/** "2026 · to Aug 27", or "2026 · since May", or just "2026". */
export function yearRange(
  year: Pick<ShopYearSummary, "label" | "sinceMonth" | "lastDay" | "endsOn">,
  t: DiverTranslator,
  locale: string,
): string {
  const stillRunning = year.lastDay < year.endsOn;
  return year.sinceMonth
    ? t("shopYear.card.rangeSince", {
        year: year.label,
        month: monthNames(locale)[year.sinceMonth - 1] ?? "",
      })
    : stillRunning
      ? t("shopYear.card.rangeToDate", {
          year: year.label,
          // The day without its year: the line already opens with it.
          date: formatMonthDay(
            Number(year.lastDay.slice(5, 7)),
            Number(year.lastDay.slice(8, 10)),
            locale,
          ),
        })
      : t("shopYear.card.range", { year: year.label });
}

/** "2,907 divers. 262 boats out. 48 reefs and wrecks." */
export function yearSentence(
  year: Pick<ShopYearSummary, "divers" | "boatsOut" | "siteCount">,
  t: DiverTranslator,
): string {
  return t("shopYear.card.sentence", {
    divers: year.divers,
    boats: year.boatsOut,
    sites: year.siteCount,
  });
}

/** The three facts: a figure and the line under it. */
export function yearFacts(
  year: Pick<ShopYearSummary, "boats" | "sites" | "busiestDay" | "daysAtSea" | "divers">,
  t: DiverTranslator,
  locale: string,
) {
  const topBoat = year.boats[0];
  const topSite = year.sites[0];
  return [
    {
      key: "busiest",
      value: year.busiestDay
        ? formatMonthDay(
            Number(year.busiestDay.day.slice(5, 7)),
            Number(year.busiestDay.day.slice(8, 10)),
            locale,
          )
        : String(year.daysAtSea),
      label: year.busiestDay
        ? t("shopYear.card.busiestDay", { divers: year.busiestDay.divers })
        : t("shopYear.card.daysAtSea"),
    },
    {
      key: "boat",
      value: String(topBoat ? topBoat.days : year.daysAtSea),
      label: topBoat
        ? t("shopYear.card.boatDays", { name: topBoat.name })
        : t("shopYear.card.daysAtSea"),
    },
    {
      key: "site",
      value: topSite ? topSite.name : String(year.divers),
      label: topSite
        ? t("shopYear.card.mostDived", { times: topSite.times })
        : t("shopYear.card.divers"),
    },
  ];
}
