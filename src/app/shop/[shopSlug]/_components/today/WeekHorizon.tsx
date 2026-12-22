import { LedgerGroup } from "@/components/ui/ledger";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** The week's door: a disclosure like Tomorrow's. */
export function WeekHorizon({
  panelClass,
  jobs,
  crewAway,
  needCover,
  t,
  children,
}: {
  /** The spine's tideline panel classes, shared with Tomorrow. */
  panelClass: string;
  jobs: number;
  /** The week's rostered crew who are away (`weekCrewAway`), named on the line. */
  crewAway: number;
  needCover: number;
  t: StaffTranslator;
  /** The week's job rows, drawn by the spine's own row renderer. */
  children: React.ReactNode;
}) {
  const week =
    crewAway > 0
      ? t("shopHome.spine.needsYouCountCrewAway", { count: jobs, away: crewAway })
      : t("shopHome.spine.needsYouCount", { count: jobs });
  return (
    <LedgerGroup
      as="h2"
      folded
      summaryVariant="row"
      className={`${panelClass} open:sm:col-span-2 sm:[&>summary]:border-0 sm:[&>summary]:rounded-panel max-sm:[&>summary]:border-b`}
      label={t("shopHome.spine.week")}
      meta={needCover > 0 ? t("shopHome.spine.weekNeedsCover", { week, boats: needCover }) : week}
    >
      <div className="mt-4">{children}</div>
    </LedgerGroup>
  );
}
