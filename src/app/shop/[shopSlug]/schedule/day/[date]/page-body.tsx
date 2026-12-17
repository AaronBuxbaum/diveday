import { notFound, redirect } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { EmptyState } from "@/components/EmptyState";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { LedgerGroup } from "@/components/ui/ledger";
import { getPastDay, pastDayStationNotes } from "@/features/day/today";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatWeekday } from "@/lib/time/format";
import { shopDaysBounds } from "@/lib/time/zoned";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { ClosingStation } from "../../../_components/today/ClosingStation";

/** **A past day, read-only**: "how did Saturday go". */
export async function PastDayPageBody({
  surface: { db, shop },
  params: { shopSlug, date },
}: StaffPageBodyProps<{ shopSlug: string; date: string }>) {
  const now = nowDate();
  const today = calendarDateInTimezone(now, shop.timezone);
  if (date === today) redirect(shopPath(shopSlug));
  if (date > today) notFound();
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);

  // Both per-trip readers answer an empty map for no trips, so an empty day reads nothing.
  const { stations, headCountCloses, notBack } = await getPastDay(db, shop, date, now);
  // What a day read later must say that the evening could leave unsaid.
  const stationNotes = (station: (typeof stations)[number]) => {
    const headCountClose = headCountCloses.get(station.tripId) ?? null;
    const notes = pastDayStationNotes({
      close: station,
      day: date,
      timeZone: shop.timezone,
      closedAt: headCountClose?.closedAt ?? null,
      notBackDive: notBack.get(station.tripId) ?? null,
    });
    return {
      headCountClose,
      countedLaterOn: notes.countedLaterOn
        ? formatCalendarDate(notes.countedLaterOn, locale)
        : undefined,
      notes: [
        ...(notes.crewNotCounted ? [t("closeout.pastDay.crewNotCounted")] : []),
        ...(notes.notBackDive !== null
          ? [t("closeout.pastDay.resolvedNotBack", { dive: notes.notBackDive })]
          : []),
      ],
    };
  };

  return (
    <StaffPage width="full">
      <ShopPageHeader
        eyebrow={t("shared.shopNavLinks.board")}
        title={formatCalendarDate(date, locale)}
        meta={
          <span className="text-sm text-muted">
            {formatWeekday(shopDaysBounds(date, date, shop.timezone).from, locale, shop.timezone)}
          </span>
        }
      />
      {stations.length === 0 ? (
        <EmptyState title={t("closeout.pastDay.empty")} className="mt-8" />
      ) : (
        <LedgerGroup as="h2" label={t("shopHome.spine.departuresLabel")} className="mt-8">
          <ol className="flex flex-col gap-5">
            {stations.map((station) => (
              <ClosingStation
                key={station.tripId}
                close={station}
                {...stationNotes(station)}
                shopSlug={shopSlug}
                locale={locale}
                timeZone={shop.timezone}
                t={t}
              />
            ))}
          </ol>
        </LedgerGroup>
      )}
    </StaffPage>
  );
}
