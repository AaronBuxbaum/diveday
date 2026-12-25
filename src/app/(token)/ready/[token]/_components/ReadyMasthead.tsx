import type { ReactNode } from "react";
import { TripActions } from "@/app/s/[shopSlug]/trips/[id]/_components/TripActions";
import { ThreadShell } from "@/components/thread/ThreadShell";
import type { ReadyThreadData } from "@/features/boarding/ready-page";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { publicAppUrl } from "@/lib/messages/notifications";
import { publicTripCalendarPath, publicTripPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import {
  formatRelativeDay,
  formatShortDate,
  formatTime,
  formatTimeRangeTz,
} from "@/lib/time/format";
import { courseDaysForMeetings } from "@/lib/training/courses";

/**
 * **The facts the top of `/ready` states**, and the only ones: whose shop,
 * which departure, when, and when to be there. Both of the page's openings
 * read them, the ordinary masthead and the "You've got a seat" card a booking
 * lands on, and both can be built from one narrow row (`getBookedCard`,
 * src/features/boarding/ready.ts) as well as from the full loader, which is what lets the
 * booked card paint before the thread's reads have finished.
 */
export type MastheadFacts = {
  courseSession?: boolean;
  walletUrl?: string;
  shop: { name: string; slug: string; timezone: string; dockCallMinutes: number };
  trip: { id: string; title: string; startsAt: Date; endsAt: Date };
  /**
   * The departure's meeting days when it meets on more than one: the
   * when line says day one's own hours, and each day is listed with its own.
   */
  days?: readonly { startsAt: Date; endsAt: Date; meetingPlace?: string }[];
  /** A scheduled hotel pickup replaces the dock call: the diver is told where they are collected. */
  pickup: { time: string | null; location: string | null };
};

/** The when line's two halves: the day and date, and the time range. */
export function mastheadWhenParts(
  facts: MastheadFacts,
  locale: string,
  now: Date,
): { day: string; hours: string } {
  const { trip, shop } = facts;
  // A run's own window spans every day; day one's hours are the ones to state.
  const first = facts.days && facts.days.length > 1 ? facts.days[0] : undefined;
  const window = first ?? trip;
  const relative = formatRelativeDay(trip.startsAt, now, locale, shop.timezone);
  const lead = relative.charAt(0).toLocaleUpperCase(locale) + relative.slice(1);
  const date = formatShortDate(trip.startsAt, locale, shop.timezone);
  return {
    day: `${lead} · ${date}`,
    hours: formatTimeRangeTz(window.startsAt, window.endsAt, locale, shop.timezone),
  };
}

/**
 * **Every day a multi-day departure meets, with its own hours**: a pool night at 6 PM and an
 * open-water Saturday at 8 AM are one course, and a diver checks both here.
 */
export function MastheadDays({
  facts,
  locale,
  t,
}: {
  facts: MastheadFacts;
  locale: string;
  t: DiverTranslator;
}) {
  const days = facts.days ?? [];
  if (days.length < 2 && !days[0]?.meetingPlace) return null;
  return (
    <ul className="mt-2 space-y-1 text-sm text-muted tabular-nums" data-testid="ready-meeting-days">
      {days.map((day, index) => (
        <li key={day.startsAt.toISOString()}>
          {t("ready.meetingDayLine", {
            number: index + 1,
            date: formatShortDate(day.startsAt, locale, facts.shop.timezone),
            hours: formatTimeRangeTz(day.startsAt, day.endsAt, locale, facts.shop.timezone),
          })}
          {day.meetingPlace ? (
            <span className="block font-medium text-foreground">{day.meetingPlace}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * When to be there: the hotel pickup where one is scheduled, otherwise the dock call: the
 * day-before email already says it, and this page is where a diver re-checks it the morning of.
 */
export function mastheadArrivalLine(
  facts: MastheadFacts,
  locale: string,
  t: DiverTranslator,
): string {
  if (facts.pickup.time) {
    return t("ready.hotelPickupHeaderLine", {
      time: facts.pickup.time,
      location: facts.pickup.location ?? t("ready.hotelPickupLocationNotSet"),
    });
  }
  if (facts.courseSession) {
    return t("ready.courseStartLine", {
      time: formatTime(facts.trip.startsAt, locale, facts.shop.timezone),
    });
  }
  const dockCallAt = new Date(facts.trip.startsAt.getTime() - facts.shop.dockCallMinutes * 60_000);
  return t("ready.dockCallLine", {
    time: formatTime(dockCallAt, locale, facts.shop.timezone),
    dock: t("notifications.common.dockCallMinutes", { minutes: facts.shop.dockCallMinutes }),
  });
}

/**
 * The calendar and share row, and the line that says what this page is.
 *
 * `shareUrl` is the **public trip page**, never this one: this URL *is* a
 * bearer capability that can cancel the booking and move its refund, and
 * "share with a buddy" must not hand that to a group chat
 * (docs/engineering/capability-telemetry-runbook.md). Absolute where a
 * canonical origin is configured, since it exists to be pasted somewhere.
 */
export function MastheadDoors({ facts, t }: { facts: MastheadFacts; t: DiverTranslator }) {
  const tripPath = publicTripPath(facts.shop.slug, facts.trip.id);
  const origin = publicAppUrl();
  const shareUrl = origin ? new URL(tripPath, `${origin}/`).toString() : tripPath;
  return (
    <>
      <TripActions
        calendarUrl={publicTripCalendarPath(facts.shop.slug, facts.trip.id)}
        shareUrl={shareUrl}
        wallet={
          facts.walletUrl ? { href: facts.walletUrl, label: t("wallet.addToWallet") } : undefined
        }
      />
      <p className="mt-3 text-sm text-muted">
        {t(facts.courseSession ? "ready.keepThisPageCourse" : "ready.keepThisPage")}
      </p>
    </>
  );
}

/**
 * The ordinary masthead's lines under the trip's title: when, the dive-day
 * line on the day itself, when to be there, and the doors.
 */
export function ReadyMastheadMeta({
  facts,
  locale,
  now,
  t,
  dateActions,
}: {
  facts: MastheadFacts;
  locale: string;
  now: Date;
  t: DiverTranslator;
  dateActions?: ReactNode;
}) {
  return (
    <>
      <MastheadWhen facts={facts} locale={locale} now={now} />
      <MastheadDays facts={facts} locale={locale} t={t} />
      {dateActions}
      {/* The one number that matters on the morning of the trip, a shade
          stronger than the date line, never shouting. "Today" is said once,
          on the date line; "Today’s the
          day." under it said it twice. */}
      <p className="mt-1 text-base font-medium">{mastheadArrivalLine(facts, locale, t)}</p>
      <MastheadDoors facts={facts} t={t} />
    </>
  );
}

/**
 * **"Tomorrow · Sun, Oct 11 · 7:00 AM – 10:30 AM EDT"** — the relative day first, as the line's
 * lead, so it can never orphan; the time range does not break, so the line wraps only at the
 * separator before it.
 */
export function MastheadWhen({
  facts,
  locale,
  now,
}: {
  facts: MastheadFacts;
  locale: string;
  now: Date;
}) {
  const { day, hours } = mastheadWhenParts(facts, locale, now);
  return (
    <p className="mt-1 text-base text-muted">
      {day} · <span className="whitespace-nowrap">{hours}</span>
    </p>
  );
}

/** The masthead's facts as the full loader reads them; the day sheet states the same ones. */
export function readyMastheadFacts(data: ReadyThreadData): MastheadFacts {
  const courseDays = data.courseSession
    ? courseDaysForMeetings(data.trip.course?.scheduleDays ?? [], data.meetingDays.length)
    : [];
  return {
    shop: {
      name: data.detail.shop.name,
      slug: data.shop.slug,
      timezone: data.detail.shop.timezone,
      dockCallMinutes: data.shop.dockCallMinutes,
    },
    trip: data.detail.trip,
    days: data.meetingDays.map((day, index) => ({
      ...day,
      meetingPlace: courseDays[index]?.meetingPlace,
    })),
    courseSession: data.courseSession,
    pickup: { time: data.pickupTime, location: data.hotelPickupLocation },
  };
}

/** The full thread and narrow booked card use the same masthead facts. */
function ReadyThreadMasthead({
  data,
  locale,
  t,
  dateActions,
}: {
  data: ReadyThreadData & { walletUrl?: string };
  locale: string;
  t: DiverTranslator;
  dateActions: ReactNode;
}) {
  return (
    <ReadyMastheadMeta
      facts={{ ...readyMastheadFacts(data), walletUrl: data.walletUrl }}
      locale={locale}
      now={nowDate()}
      t={t}
      dateActions={dateActions}
    />
  );
}

/** Keep every client thread child under the same provider as the booked opening. */
export function ReadyThreadPage({
  data,
  locale,
  t,
  dateActions,
  children,
}: {
  data: ReadyThreadData & { walletUrl?: string };
  locale: DiverLocale;
  t: DiverTranslator;
  dateActions: ReactNode;
  children: ReactNode;
}) {
  return (
    <DiverIntlProvider
      locale={locale}
      timeZone={data.detail.shop.timezone}
      namespaces={["rental", "common", "trip"]}
    >
      <ThreadShell
        shopName={data.detail.shop.name}
        title={data.detail.trip.title}
        meta={<ReadyThreadMasthead data={data} locale={locale} t={t} dateActions={dateActions} />}
      >
        {children}
      </ThreadShell>
    </DiverIntlProvider>
  );
}
