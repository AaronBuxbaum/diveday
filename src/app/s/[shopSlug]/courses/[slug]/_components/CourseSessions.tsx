import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { groupLabelClass } from "@/components/ui/group-label";
import { LEAD_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import type { DiverTranslator } from "@/i18n/messages";
import { publicSchedulePath, publicTripPath } from "@/lib/public-site/public-routes";
import { formatShortDate, formatTimeRangeTz, formatTimeTz } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { toDateInputValue, utcToWallTime } from "@/lib/time/zoned";
import { capacityLabel, isFull } from "@/lib/trips/trips";

/** What a session row reads off the schedule. */
export type CourseSession = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  booked: number;
  /** The session's site, or null when the shop has not set one. */
  siteName?: string | null;
  /** First names of the instructors who agreed to be named and are not away. */
  instructors?: readonly string[];
};

/** Instructor and site text stay within the row's single link (visual review 2026-10-24, B42). */
export function sessionLead(
  session: CourseSession,
  locale: string,
  t: DiverTranslator,
): string | null {
  const names = session.instructors ?? [];
  const parts = [
    names.length > 0
      ? t("course.sessionWith", {
          names: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(names),
        })
      : null,
    session.siteName ?? null,
  ].filter((part): part is string => part !== null && part !== "");
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Shop-local dates, times, and remaining seats for one session row. */
export function sessionFacts(
  session: { startsAt: Date; endsAt: Date; capacity: number; booked: number },
  timezone: string,
  locale: string,
  t: DiverTranslator,
) {
  // Use shop-local days so a multi-day course shows its full date span.
  const startDay = toDateInputValue(utcToWallTime(session.startsAt, timezone));
  const endDay = toDateInputValue(utcToWallTime(session.endsAt, timezone));
  const multiDay = startDay !== endDay;
  const capacityLabelValue = capacityLabel(session);
  return {
    dates: multiDay
      ? `${formatShortDate(session.startsAt, locale, timezone)} – ${formatShortDate(session.endsAt, locale, timezone)}`
      : formatShortDate(session.startsAt, locale, timezone),
    time: multiDay
      ? t("course.startsAt", { time: formatTimeTz(session.startsAt, locale, timezone) })
      : formatTimeRangeTz(session.startsAt, session.endsAt, locale, timezone),
    capacity:
      capacityLabelValue.kind === "full"
        ? t("fallback.full")
        : t("fallback.spotsLeft", { count: capacityLabelValue.remaining }),
  };
}

/**
 * Principles 8/10: feature the first bookable date as the panel's primary
 * action. If all dates are full, feature the first full date; the waitlist is
 * a secondary fallback. Remaining sessions stay in schedule order, and each
 * linked trip page owns booking, readiness, capacity, and payment.
 */
export function CourseSessions({
  sessions,
  shopSlug,
  timezone,
  locale,
  inquiryHref,
  waitlistOn = true,
  t,
}: {
  sessions: CourseSession[];
  shopSlug: string;
  timezone: string;
  locale: string;
  /** Anchor to the "Get in touch" composer, or null when the shop published no address. */
  inquiryHref: string | null;
  /** The shop keeps a wait list (the Features page); off, a full date offers none. */
  waitlistOn?: boolean;
  t: DiverTranslator;
}) {
  const fullLabel = waitlistOn ? t("course.joinWaitList") : t("course.seeFullDate");
  // Full earlier dates remain in the rows; the featured open date is labeled accordingly.
  const next = firstBookableCourseSession(sessions);
  const later = sessions.filter((session) => session !== next);
  const nextIsSoonest = next === sessions[0];
  return (
    <section id="dates" className="mt-14 scroll-mt-8">
      {/* The panel rung, like the hero panel above it: this was `rounded-3xl`,
          24px, a corner the ladder does not have (K-378). */}
      <div className="rounded-panel border border-primary/15 bg-primary/5 p-6 sm:p-8">
        <h2 className={LEAD_TITLE_CLASS}>{t("course.datesHeading")}</h2>
        {!next ? (
          <p className="mt-4 max-w-2xl text-muted">
            {t("course.noDatesLead")}{" "}
            <Link
              href={publicSchedulePath(shopSlug)}
              className="font-medium text-primary hover:underline"
            >
              {t("course.seeFullSchedule")}
            </Link>
            {inquiryHref ? (
              <>
                , or{" "}
                <Link href={inquiryHref} className="font-medium text-primary hover:underline">
                  {t("course.orAskUs")}
                </Link>
                .
              </>
            ) : (
              ` ${t("course.orGetInTouch")}`
            )}
          </p>
        ) : (
          <>
            {(() => {
              const facts = sessionFacts(next, timezone, locale, t);
              const lead = sessionLead(next, locale, t);
              const full = isFull(next);
              return (
                <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
                  <div className="min-w-0">
                    <p className={groupLabelClass("primary")}>
                      {nextIsSoonest ? t("course.nextDate") : t("course.nextOpenDate")}
                    </p>
                    <p className={`mt-1 ${SUB_TITLE_CLASS}`}>{facts.dates}</p>
                    <p className="mt-1 text-sm text-muted">
                      {facts.time} · {facts.capacity}
                    </p>
                    {lead ? <p className="mt-0.5 text-sm text-muted">{lead}</p> : null}
                  </div>
                  <Link
                    href={publicTripPath(shopSlug, next.id)}
                    className={buttonClass({ variant: full ? "secondary" : "primary" })}
                  >
                    {full ? fullLabel : t("course.enrollOnThisDate")}
                  </Link>
                </div>
              );
            })()}
            {later.length > 0 ? (
              <div className="mt-8">
                <h3 className={groupLabelClass()}>{t("course.moreDates")}</h3>
                <ul className="mt-1 divide-y divide-border">
                  {later.map((session) => {
                    const facts = sessionFacts(session, timezone, locale, t);
                    const lead = sessionLead(session, locale, t);
                    const full = isFull(session);
                    // The whole date row is one link (visual review 2026-10-24, B42).
                    return (
                      <li key={session.id}>
                        <Link
                          href={publicTripPath(shopSlug, session.id)}
                          className="group/session flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3"
                        >
                          <span className="min-w-0">
                            <span className="block font-medium group-hover/session:underline">
                              {facts.dates}
                            </span>
                            <span className="mt-0.5 block text-sm text-muted">
                              {facts.time} · {facts.capacity}
                            </span>
                            {lead ? (
                              <span className="mt-0.5 block text-sm text-muted">{lead}</span>
                            ) : null}
                          </span>
                          <span className={buttonClass({ variant: "secondary", size: "sm" })}>
                            {full ? fullLabel : t("course.enrollOnThisDate")}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * Phone CTA mirrors `#dates` (UX audit #8): enroll if any date is open, the
 * same word the form says;
 * otherwise show the enabled waitlist or full-date label. With no dates,
 * request only when an inquiry exists.
 */
export function courseFootBar(
  sessions: ReadonlyArray<{ capacity: number; booked: number }>,
  inquiryHref: string | null,
  t: DiverTranslator,
  waitlistOn = true,
): { href: string; label: string } | null {
  if (sessions.length > 0) {
    return {
      href: "#dates",
      label: sessions.some((session) => !isFull(session))
        ? t("booking.enroll")
        : waitlistOn
          ? t("course.joinWaitList")
          : t("course.seeFullDate"),
    };
  }
  return inquiryHref ? { href: inquiryHref, label: t("course.requestDateLink") } : null;
}

/** First open session, or the first full session when none can be booked. */
export function firstBookableCourseSession(
  sessions: readonly CourseSession[],
): CourseSession | undefined {
  return sessions.find((session) => !isFull(session)) ?? sessions[0];
}
