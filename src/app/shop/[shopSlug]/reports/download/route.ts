import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import {
  canPersonViewShopReports,
  formatReportMoney,
  getYearMonthInputs,
  summarizeMonth,
} from "@/features/reports/reporting";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { toShopCurrency } from "@/lib/money/money";
import { exportDateStamp } from "@/lib/records/export";
import { currentShopSeason, shopSeasonOf } from "@/lib/reports/season";
import { type MonthRef, parseMonthKey } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { monthReportFile } from "./month-report-file";
import { yearReportCsv } from "./year-report-csv";

/**
 * A CSV of one month's report — "just this month's numbers" for an owner's
 * accountant, distinct from the full-shop export (the right tool for a
 * bookkeeper, the wrong one for this). Same gate as the page itself
 * (canPersonViewShopReports), re-checked against the database for the same
 * reason: revenue access has to close the instant a manager is demoted or
 * disabled, not at their next sign-in.
 *
 * One tidy table (`monthReportCsv`): the headline numbers, the money by line
 * (the page's own query, issue #2305) and the trip breakdown, one fact per
 * row under one header, through buildCsv (src/lib/records/export.ts) rather than a
 * second serializer. `?month=` is read directly, not re-clamped to
 * the shop's own earliest month the way the page's picker is: a hand-edited
 * out-of-range month downloads an honest, empty report rather than a page
 * that needs a floor to stay usable. `?year=` cuts the year instead, as
 * twelve month rows (`yearReportCsv`). A slug that is not the session's shop
 * is a 404 rather than this shop's file under that shop's name.
 */
export async function GET(request: Request, { params }: { params: Promise<{ shopSlug: string }> }) {
  const { shopSlug } = await params;
  const session = await requireStaffSession();
  const db = await getDb();
  const shop = await getShopById(db, session.user.shopId);
  if (!shop || shop.slug !== shopSlug) return new Response("Not found", { status: 404 });
  if (!(await canPersonViewShopReports(db, shop.id, session.user.personId))) {
    return new Response("Reports are limited to the shop's owner or manager.", { status: 403 });
  }
  const currency = toShopCurrency(shop.currency);

  const now = nowDate();
  const todayWall = utcToWallTime(now, shop.timezone);
  const search = new URL(request.url).searchParams;
  const yearParam = search.get("year");
  if (yearParam !== null) {
    // The year as twelve month rows (fourth UX review, item 25). Parsed, never
    // trusted: four digits, no later than this year. The year is the shop's
    // season, as on the page (issue #2657).
    const seasonStart = { month: shop.seasonStartMonth, day: shop.seasonStartDay };
    const year = /^\d{4}$/.test(yearParam) ? Number(yearParam) : null;
    if (year === null || year > currentShopSeason(now, shop.timezone, seasonStart).year) {
      return new Response("Expected year=YYYY", { status: 400 });
    }
    const months = await getYearMonthInputs(db, shop.id, {
      timeZone: shop.timezone,
      currency,
      ...shopSeasonOf(year, seasonStart),
      now,
    });
    const money = (cents: number) => formatReportMoney(cents, currency, shop.defaultLocale);
    const csv = yearReportCsv(
      months.map(({ month, input }) => ({ month, report: summarizeMonth(input) })),
      money,
    );
    return csvResponse(
      csv,
      `diveday-report-${shop.slug}-${year}-${exportDateStamp(now, shop.timezone)}.csv`,
    );
  }
  const requested = parseMonthKey(search.get("month"));
  const current: MonthRef = requested ?? { year: todayWall.year, month: todayWall.month };
  const t = staffTranslator(await requestLocale(shop.defaultLocale));
  const { fileName, csv } = await monthReportFile(db, shop, current, now, t);
  return csvResponse(csv, fileName);
}

function csvResponse(csv: string, fileName: string): Response {
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
