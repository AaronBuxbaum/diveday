import { LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import type { CrewedSessionSummary } from "@/features/day/today";
import { awayDatesText } from "@/i18n/away-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import { formatShortDate, formatTime } from "@/lib/time/format";
import { CantMakeItControl, CoverAskedLine } from "./CantMakeItControl";

/**
 * The instructor's lens over the day spine (20260721-role-aware-landing): the course sessions they
 * teach this week, each with student readiness at a glance. It is its own labeled group between the
 * summary sentence and the first station, in the spine's own grammar rather than a stack of sunken
 * cards (ADR 20260827-clearwater-surface-language, decision 2).
 */
export function YourSessions({
  sessions,
  shopSlug,
  timeZone,
  locale,
  now,
  canAskForCover,
}: {
  sessions: readonly CrewedSessionSummary[];
  shopSlug: string;
  timeZone: string;
  locale: string;
  now: Date;
  canAskForCover: boolean;
}) {
  if (sessions.length === 0) return null;
  const t = staffTranslator(locale);
  return (
    <LedgerGroup as="h2" id="your-sessions-heading" label={t("today.yourSessions.heading")}>
      <ul>
        {sessions.map((session) => (
          <LedgerRow
            key={session.tripId}
            href={`/shop/${shopSlug}/trips/${session.tripId}`}
            linkLabel={t("today.yourSessions.openRoster")}
            stacked
            trailing={
              canAskForCover && session.startsAt > now ? (
                <CantMakeItControl
                  tripId={session.tripId}
                  title={session.title}
                  asked={session.coverAsked ?? false}
                  t={t}
                />
              ) : null
            }
          >
            <div className="min-w-0">
              <p className="font-medium">{session.title}</p>
              <p className="mt-0.5 text-sm text-muted tabular-nums">
                {[
                  formatShortDate(session.startsAt, locale, timeZone),
                  formatTime(session.startsAt, locale, timeZone),
                  session.courseTitle,
                ]
                  .filter(Boolean)
                  .join("\u00a0· ")}
              </p>
              <p className="mt-1 text-sm tabular-nums">
                {t("today.yourSessions.studentsCount", { count: session.booked })}
                {session.booked > 0 ? (
                  <>
                    {" · "}
                    <span className={session.ready > 0 ? "font-medium text-success" : ""}>
                      {t("today.yourSessions.readyCount", { count: session.ready })}
                    </span>
                    {" · "}
                    <span className={session.blocked > 0 ? "font-semibold text-danger" : ""}>
                      {t("today.yourSessions.blockedCount", { count: session.blocked })}
                    </span>
                  </>
                ) : null}
              </p>
              {session.coverAsked ? <CoverAskedLine t={t} /> : null}
              {session.away && session.away.length > 0 ? (
                <p className="mt-1 text-sm font-medium text-warning-strong">
                  {t("today.yourSessions.away", { dates: awayDatesText(session.away, locale) })}
                </p>
              ) : null}
            </div>
          </LedgerRow>
        ))}
      </ul>
    </LedgerGroup>
  );
}
