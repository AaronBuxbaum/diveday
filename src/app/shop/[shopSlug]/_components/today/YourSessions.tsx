import { LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import type { CrewedSessionSummary } from "@/features/day/today";
import { awayDatesText } from "@/i18n/away-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import { formatShortDate, formatTime } from "@/lib/time/format";

/**
 * The instructor's lens over the day spine (20260721-role-aware-landing): the
 * course sessions they teach this week, each with student readiness at a
 * glance. Renders nothing when the person teaches nothing this week — the lens
 * never adds an empty section.
 *
 * It is its own labeled group between the summary sentence and the first
 * station, in the spine's own grammar rather than a stack of sunken cards (ADR
 * 20260827-clearwater-surface-language, decision 2).
 *
 * **A session on a day the reader said they are away says so** (fourth
 * review, item 12), in warning ink under the counts: "2 ready · 0 blocked"
 * read as all well on a Sunday the instructor would not be there.
 */
export function YourSessions({
  sessions,
  shopSlug,
  timeZone,
  locale,
}: {
  sessions: readonly CrewedSessionSummary[];
  shopSlug: string;
  timeZone: string;
  locale: string;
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
          >
            <div className="min-w-0">
              <p className="font-medium">{session.title}</p>
              <p className="mt-0.5 text-sm text-muted tabular-nums">
                {/* The dot stays on the fact before it, so a wrapped line never opens with one. */}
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
