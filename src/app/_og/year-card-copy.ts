import type { ShopYearSummary } from "@/features/reports/shop-year";
import type { DiverTranslator } from "@/i18n/messages";
import { formatMonthDay, monthNames } from "@/lib/time/format";
import type { YearCardCopy } from "./year-card";

/** Every word on the year card, in one place (ADR 20260908-one-hand, decision 6, lever T). */
export function yearCardCopy({
  shopName,
  year,
  t,
  locale,
}: {
  shopName: string;
  year: ShopYearSummary;
  t: DiverTranslator;
  locale: string;
}): YearCardCopy {
  const stillRunning = year.lastDay < year.endsOn;
  const range = year.sinceMonth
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

  const topBoat = year.boats[0];
  const topSite = year.sites[0];
  return {
    shopName,
    range,
    sentence: t("shopYear.card.sentence", {
      divers: year.divers,
      boats: year.boatsOut,
      sites: year.siteCount,
    }),
    facts: [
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
    ],
  };
}
