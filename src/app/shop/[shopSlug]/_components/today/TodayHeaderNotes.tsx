import Link from "next/link";
import { ConnectivityStatus } from "@/components/ConnectivityStatus";
import type { getTodayWork } from "@/features/day/today";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatShortDate, formatTime } from "@/lib/time/format";

type NextDeparture = NonNullable<Awaited<ReturnType<typeof getTodayWork>>["nextDeparture"]>;

/** What sits under the date: the next boat on an empty board, the offline marker. */
export function TodayHeaderNotes({
  shopSlug,
  quietDay,
  hasStations,
  boatsToday,
  nextDeparture,
  showFirstRunChecklist,
  locale,
  timeZone,
  t,
}: {
  shopSlug: string;
  quietDay: boolean;
  hasStations: boolean;
  /** Boats ran today, so the board is not new, only finished: "yet" would be wrong. */
  boatsToday: boolean;
  nextDeparture: NextDeparture | null;
  showFirstRunChecklist: boolean;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  return (
    <>
      {/* First run says nothing here: the
            checklist below counts what is left, and its share row carries the
            address as a copy control rather than a URL printed in prose. */}
      {!quietDay && !hasStations && nextDeparture ? (
        <p className="mt-1 max-w-2xl text-muted">
          {t.rich("shopHome.nextDeparture", {
            link: (chunks) => (
              <Link
                href={`/shop/${shopSlug}/trips/${nextDeparture.tripId}`}
                className="font-medium text-primary hover:underline"
              >
                {chunks}
              </Link>
            ),
            title: nextDeparture.title,
            date: formatShortDate(nextDeparture.startsAt, locale, timeZone),
            time: formatTime(nextDeparture.startsAt, locale, timeZone),
          })}
        </p>
      ) : null}
      {!quietDay && !hasStations && !nextDeparture && !showFirstRunChecklist ? (
        <p className="mt-1 max-w-2xl text-muted">
          {t(boatsToday ? "shopHome.noDeparturesLeft" : "shopHome.noDeparturesEmpty")}{" "}
          <Link
            href={`/shop/${shopSlug}/schedule/board?add=1`}
            className="font-medium whitespace-nowrap text-primary hover:underline"
          >
            {t("shopHome.scheduleTrip")}
          </Link>
        </p>
      ) : null}
      <ConnectivityStatus
        offlineLabel={t("shopHome.offlineLabel")}
        onlyWhenOffline
        className="mt-2"
        copy={{
          online: t("shared.connectivity.online"),
          onlineTitle: t("shared.connectivity.onlineTitle"),
          offlineTitle: t("shared.connectivity.offlineTitle"),
        }}
      />
    </>
  );
}
