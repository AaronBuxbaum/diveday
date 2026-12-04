import type { StaffTranslator } from "@/i18n/staff-messages";
import type { SimilarDiver } from "@/lib/people/diver-choice-types";
import { displayStoredPhoneWhole } from "@/lib/people/forgiving-fields";
import { candidateBirthDate } from "@/lib/people/name-match-evidence";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { formatShortDate } from "@/lib/time/format";

/**
 * What one candidate on the counter's "is this the same person?" prompt
 * carries after its name: the contact on file, the date of birth (H-20260916-unconfirmed-identity-withhold-cost, issue
 * #1698) and the last dive day this shop can put behind the name (issue
 * #1556). Shared by the trip's Add-diver section, `/divers?add=1` and the seat
 * panel.
 *
 * Each fact prints only when it has a value, so a candidate with nothing on
 * file adds no empty parenthesis and no stray separator. Whether a missing
 * dive day is said is the caller's (`noDiveDayNeedsSaying`).
 */
export function NameMatchCandidateFacts({
  match,
  sayNoDiveDay,
  t,
  locale,
  timeZone,
  size,
}: {
  match: SimilarDiver;
  sayNoDiveDay: boolean;
  t: StaffTranslator;
  locale: string;
  /** The shop's own zone, so the last dive day is dated in it. */
  timeZone: string;
  size: "xs" | "sm";
}) {
  const factClass = size === "xs" ? "text-muted text-xs ms-1" : "text-muted text-sm ms-1";
  const dateOfBirth = candidateBirthDate(match);
  return (
    <>
      {match.email || match.phone ? (
        <span className={factClass}>
          ({[match.email, displayStoredPhoneWhole(match.phone)].filter(Boolean).join(", ")})
        </span>
      ) : null}
      {dateOfBirth ? (
        <span className={factClass}>
          {t("divers.page.confirmMatchesBorn", { date: formatCalendarDate(dateOfBirth, locale) })}
        </span>
      ) : null}
      {match.lastDiveDayAt ? (
        <span className={factClass}>
          {t("divers.page.confirmMatchesLastDive", {
            date: formatShortDate(match.lastDiveDayAt, locale, timeZone),
          })}
        </span>
      ) : sayNoDiveDay ? (
        <span className={factClass}>{t("divers.page.confirmMatchesNoDiveDay")}</span>
      ) : null}
    </>
  );
}
