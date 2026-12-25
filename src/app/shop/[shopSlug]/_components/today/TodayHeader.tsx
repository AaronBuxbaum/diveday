import { DayHeader } from "@/app/shop/[shopSlug]/_components/day/DayHeader";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatMonthDay, formatTime, formatWeekday } from "@/lib/time/format";
import { utcToWallTime } from "@/lib/time/zoned";
import { TodayHeaderNotes } from "./TodayHeaderNotes";
import { TodayPrintDoor } from "./TodayPrintDoor";
import { TodayUpdated } from "./TodayUpdated";
import type { TodayReading } from "./today-reading";

/** The date, what the day is in one sentence, and the day's printed bundle. */
export function TodayHeader({
  reading: { home, moments, spine, needsYou, daySummaryText, boatsToday, quietDay },
  shop,
  shopSlug,
  now,
  locale,
  t,
}: {
  reading: TodayReading;
  shop: { timezone: string };
  shopSlug: string;
  now: Date;
  locale: string;
  t: StaffTranslator;
}) {
  const { firstMorning, showFirstRunChecklist } = moments;
  const today = utcToWallTime(now, shop.timezone);
  return (
    <DayHeader
      summaryHref={!firstMorning && needsYou.count > 0 ? "#needs-you" : undefined}
      weekday={formatWeekday(now, locale, shop.timezone)}
      date={formatMonthDay(today.month, today.day, locale)}
      summary={
        firstMorning
          ? t("shopHome.firstRun.pageTitle")
          : quietDay
            ? t("shopHome.spine.quietSentence")
            : (daySummaryText ?? "")
      }
      // The paper day (N-54) holds today’s departures in one printable document. A link, not
      // `PrintTripBundleButton`'s form: that one records the click and so has to `window.open`,
      // which a popup blocker can refuse silently; a real link is a navigation no blocker
      // touches, so there is no refusal to explain.
      action={
        spine.stations.length > 0 || home.eveningClose.stations.length > 0 ? (
          <TodayPrintDoor shopSlug={shopSlug} t={t} />
        ) : null
      }
    >
      <TodayHeaderNotes
        shopSlug={shopSlug}
        quietDay={quietDay}
        hasStations={spine.stations.length > 0}
        boatsToday={boatsToday}
        nextDeparture={home.work.nextDeparture}
        showFirstRunChecklist={showFirstRunChecklist}
        locale={locale}
        timeZone={shop.timezone}
        t={t}
      />
      <TodayUpdated t={t} time={formatTime(now, locale, shop.timezone)} />
    </DayHeader>
  );
}
