import type { ShopSurface } from "@/features/accounts/session";
import { earliestReportedTripStart, getSafetyPage } from "@/features/safety/safety-report";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { isoDate } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { formatDateWithYear, formatMonthDay, formatTimeZoneName } from "@/lib/time/format";
import { shopMonthBounds, utcToWallTime } from "@/lib/time/zoned";
import { safetyFigures } from "./safety-figures";
import { safetyMonthTiles } from "./safety-month-tiles";
import { safetyPeriod } from "./safety-period";

/**
 * **The Safety report, read once** for the screen and for the sheet printed from it: the month or
 * year `?month=` / `?year=` names, the figures, the month's tiles and the lists behind them.
 */
export async function readSafetyReport({
  shopSlug,
  session,
  db,
  shop,
  month,
  year: yearParam,
}: Pick<ShopSurface, "session" | "db" | "shop"> & {
  shopSlug: string;
  month: string | undefined;
  year: string | undefined;
}) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const tz = shop.timezone;
  const now = nowDate();

  const todayWall = utcToWallTime(now, tz);
  const { year, current, isThisMonth, prevKey, nextKey } = safetyPeriod({
    month,
    year: yearParam,
    earliest: await earliestReportedTripStart(db, shop.id),
    today: { year: todayWall.year, month: todayWall.month },
    timeZone: tz,
  });

  const { from, to } = year ? year.bounds(tz) : shopMonthBounds(current, tz);
  // The year is the sum of its months, each read by its own rules (review F1).
  const { yearMonths, safety, incidents } = await getSafetyPage(
    db,
    shop.id,
    session.user.personId,
    {
      year: year ? year.number : null,
      from,
      to,
      timeZone: tz,
      now,
    },
  );
  // A draft is unfinished and can still be discarded, so the figure counts
  // filed reports and names the drafts beside them (review F4).
  const draftReports = incidents.filter((report) => report.status === "draft").length;

  const lastDay = new Date(Date.UTC(current.year, current.month, 0)).getUTCDate();
  const activityHref = year
    ? `${shopPath(shopSlug, "settings", "activity")}?kind=safety&from=${isoDate(year.number, 1, 1)}&to=${isoDate(year.number, 12, 31)}`
    : `${shopPath(shopSlug, "settings", "activity")}?kind=safety&from=${isoDate(current.year, current.month, 1)}&to=${isoDate(current.year, current.month, lastDay)}`;
  const filed = incidents.length - draftReports;
  const figures = safetyFigures({
    t,
    safety,
    yearMonths,
    isYear: year !== null,
    filed,
    drafts: draftReports,
    activityHref,
  });
  const monthTiles = safetyMonthTiles({
    t,
    safety,
    filed,
    drafts: draftReports,
    activityHref,
    staffingHref: shop.crewScheduleEnabled ? shopPath(shopSlug, "staffing") : null,
  });

  // On paper the year must say whose record it is, over which days, in which
  // zone, and when it was printed (review F3): a broker's file holds many.
  const printedDays = year
    ? {
        start: formatMonthDay(1, 1, locale),
        end: year.isThisYear
          ? formatMonthDay(todayWall.month, todayWall.day, locale)
          : formatMonthDay(12, 31, locale),
        year: String(year.number),
      }
    : {
        start: formatMonthDay(current.month, 1, locale),
        end: formatMonthDay(current.month, isThisMonth ? todayWall.day : lastDay, locale),
        year: String(current.year),
      };

  return {
    t,
    locale,
    tz,
    year,
    current,
    isThisMonth,
    prevKey,
    nextKey,
    safety,
    incidents,
    figures,
    monthTiles,
    printedFor: t("incidents.safety.year.printedFor", {
      shopName: shop.name,
      ...printedDays,
      zone: formatTimeZoneName(locale, tz, now),
    }),
    printedOn: formatDateWithYear(now, locale, tz),
    now,
  };
}
