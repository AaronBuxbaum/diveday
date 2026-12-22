import Link from "next/link";
import { awayDatesText } from "@/i18n/away-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { CrewPortrait } from "./CrewPortrait";
import type { mobileDepartureGroups } from "./staffing-mobile-groups";
import { WarningLine } from "./staffing-warning-line";

/** Every person keeps their own warning facts under the departure they crew. */
export function StaffingDepartureCrew({
  crew,
  href,
  t,
  locale,
}: {
  crew: ReturnType<typeof mobileDepartureGroups>[number]["crew"];
  href: string;
  t: StaffTranslator;
  locale: string;
}) {
  return crew.length > 0 ? (
    <ul className="mt-2 flex flex-wrap items-start gap-2">
      {crew.map(({ person, trip: ownTrip }) => (
        <li key={person.personId} className="max-w-full">
          <Link
            href={href}
            className="flex min-h-11 flex-col justify-center rounded-lg border border-border px-2 py-1 text-base hover:underline"
          >
            <span className="flex items-center gap-2 font-medium">
              <CrewPortrait person={person} />
              <span className="break-words">{person.name}</span>
            </span>
            {ownTrip.clashes.map((clash) => (
              <WarningLine key={clash.tripId} size="sm">
                {t("staffing.week.crewClash", { departure: clash.title })}
              </WarningLine>
            ))}
            {ownTrip.awayBlocks.length > 0 ? (
              <WarningLine size="sm">
                {t("staffing.week.awayConflict", {
                  dates: awayDatesText(ownTrip.awayBlocks, locale),
                })}
              </WarningLine>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  ) : null;
}
