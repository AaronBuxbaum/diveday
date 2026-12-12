import Link from "next/link";
import { connection } from "next/server";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { EmptyState } from "@/components/EmptyState";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { getScheduleMonth } from "@/features/trips/schedule-month";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { addMonths, type MonthRef, monthKey, monthLabel, parseMonthKey } from "@/lib/time/calendar";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { ScheduleViews, scheduleViewsCopy } from "../_components/ScheduleViews";
import { MonthBoard } from "./_components/MonthBoard";

/**
 * **The schedule's month**: each day's departures with seats sold against seats to sell, for
 * planning a season and answering "how full is March?". A day opens every boat that day; a
 * departure opens its trip. It reads; trips are made on the week.
 */
export async function ScheduleMonthPageBody({
  surface: { db, shop },
  params: { shopSlug },
  searchParams: { month: monthParam },
}: StaffPageBodyProps<{ shopSlug: string }, { month?: string }>) {
  await connection();
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const now = nowDate();
  const wall = utcToWallTime(now, shop.timezone);
  const thisMonth: MonthRef = { year: wall.year, month: wall.month };
  const month = parseMonthKey(monthParam) ?? thisMonth;
  const { weeks, seats } = await getScheduleMonth(db, shop, { month, now });
  const monthHref = (target: MonthRef) =>
    `/shop/${shopSlug}/schedule/month?month=${monthKey(target)}`;
  const isThisMonth = monthKey(month) === monthKey(thisMonth);
  const today = calendarDateInTimezone(now, shop.timezone);

  return (
    <StaffPage width="full">
      <ShopPageHeader
        eyebrow={t("schedule.month.ariaLabel")}
        title={monthLabel(month, locale)}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <Link
              href={monthHref(addMonths(month, -1))}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {t("schedule.month.previous")}
            </Link>
            {isThisMonth ? null : (
              <Link
                href={monthHref(thisMonth)}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("schedule.month.thisMonth")}
              </Link>
            )}
            <Link
              href={monthHref(addMonths(month, 1))}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {t("schedule.month.next")}
            </Link>
            {seats.capacity > 0 ? (
              <span className="text-sm text-muted tabular-nums">
                {t("schedule.week.seatTally", { taken: seats.booked, total: seats.capacity })}
              </span>
            ) : null}
          </span>
        }
      />
      <ScheduleViews
        shopSlug={shopSlug}
        crewSchedule={shop.crewScheduleEnabled}
        current="month"
        week={`${monthKey(month)}-01`}
        copy={scheduleViewsCopy(t)}
      />
      {weeks.flat().every((day) => day.departures.length === 0) ? (
        <EmptyState title={t("schedule.month.empty")} className="mt-8" />
      ) : (
        <MonthBoard
          weeks={weeks}
          today={today}
          shopSlug={shopSlug}
          locale={locale}
          timeZone={shop.timezone}
          t={t}
        />
      )}
    </StaffPage>
  );
}
