import Link from "next/link";
import { ProgressBar } from "@/components/ui/ProgressBar";
import type { MonthDay, MonthDeparture } from "@/features/trips/schedule-month";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { type CalendarDate, formatCalendarDate } from "@/lib/time/calendar-date";
import { formatTime } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { isSoldOut, seatFill } from "@/lib/trips/week-seats";

/** How many departures a day's square lists before it says how many more. */
const SHOWN_PER_DAY = 3;

/**
 * **The month, a square per day** (Monday first, as the week board). Each departure is its time,
 * its title and a bar filling with the seats sold beside the count; a sold-out boat fills in the
 * success tone. The day's number opens every boat that day. Below `sm` the grid would be too
 * narrow to read, so the month is a list of the days something sails.
 */
export function MonthBoard({
  weeks,
  today,
  shopSlug,
  locale,
  timeZone,
  t,
}: {
  weeks: MonthDay[][];
  today: CalendarDate;
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  const dayHref = (day: CalendarDate) => `/shop/${shopSlug}/schedule/boats?date=${day}`;
  const weekdays = (weeks[0] ?? []).map((cell) => weekdayName(cell.day, locale));
  const sailingDays = weeks.flat().filter((day) => day.departures.length > 0);
  const row = (departure: MonthDeparture) => (
    <DepartureLine
      key={departure.tripId}
      departure={departure}
      href={`/shop/${shopSlug}/trips/${departure.tripId}`}
      time={formatTime(departure.startsAt, locale, timeZone)}
      seats={t("schedule.week.seats", { booked: departure.booked, capacity: departure.capacity })}
    />
  );
  return (
    <section aria-label={t("schedule.month.ariaLabel")} className="mt-8">
      <ol className="space-y-6 sm:hidden">
        {sailingDays.map((day) => (
          <li key={day.day}>
            <Link
              href={dayHref(day.day)}
              aria-label={t("schedule.month.openDay", {
                date: formatCalendarDate(day.day, locale),
              })}
              className="font-semibold hover:underline"
            >
              {formatCalendarDate(day.day, locale)}
            </Link>
            <ul className="mt-2 space-y-2">{day.departures.map(row)}</ul>
          </li>
        ))}
      </ol>
      <div className="hidden sm:block">
        <div className="grid grid-cols-7 border-b border-border pb-2" aria-hidden="true">
          {weekdays.map((name) => (
            <span key={name} className="px-2 text-xs font-semibold text-muted uppercase">
              {name}
            </span>
          ))}
        </div>
        {weeks.map((week) => (
          <div
            key={week[0]?.day}
            className="grid grid-cols-7 divide-x divide-border border-b border-border"
          >
            {week.map((day) => (
              <div key={day.day} className="min-h-28 min-w-0 p-2">
                {day.outside ? null : (
                  <>
                    <Link
                      href={dayHref(day.day)}
                      aria-label={t("schedule.month.openDay", {
                        date: formatCalendarDate(day.day, locale),
                      })}
                      className={`inline-flex size-7 items-center justify-center rounded-full text-sm tabular-nums hover:bg-surface ${
                        day.day === today ? "bg-primary font-semibold text-primary-foreground" : ""
                      }`}
                    >
                      {Number(day.day.slice(8))}
                    </Link>
                    {day.departures.length > 0 ? (
                      <ul className="mt-1 space-y-1.5">
                        {day.departures.slice(0, SHOWN_PER_DAY).map(row)}
                      </ul>
                    ) : null}
                    {day.departures.length > SHOWN_PER_DAY ? (
                      <Link
                        href={dayHref(day.day)}
                        className="mt-1 block text-xs text-muted hover:underline"
                      >
                        {t("schedule.month.more", {
                          count: day.departures.length - SHOWN_PER_DAY,
                        })}
                      </Link>
                    ) : null}
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function DepartureLine({
  departure,
  href,
  time,
  seats,
}: {
  departure: MonthDeparture;
  href: string;
  time: string;
  seats: string;
}) {
  return (
    <li className="min-w-0">
      <Link href={href} className="block min-w-0 text-sm hover:underline">
        <span className="block truncate">
          <span className="tabular-nums text-muted">{time}</span> {departure.title}
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <ProgressBar
            aria-hidden="true"
            className="h-1.5 w-full max-w-16 shrink"
            segments={[
              {
                key: "sold",
                fraction: seatFill(departure),
                className: isSoldOut(departure) ? "bg-success" : "bg-primary",
              },
            ]}
          />
          <span className="text-xs whitespace-nowrap text-muted tabular-nums">{seats}</span>
        </span>
      </Link>
    </li>
  );
}

function weekdayName(day: CalendarDate, locale: string): string {
  return cachedFormatter("dt", Intl.DateTimeFormat, locale, {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${day}T12:00:00Z`));
}
