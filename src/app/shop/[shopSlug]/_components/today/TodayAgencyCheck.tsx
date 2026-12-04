import type { ReactNode } from "react";
import { AgencyCheckAll } from "@/app/shop/[shopSlug]/_components/agency-check/AgencyCheckAll";
import { AgencyCheckHost } from "@/app/shop/[shopSlug]/_components/agency-check/AgencyCheckHost";
import {
  agencyCheckAllCopy,
  agencyCheckCopies,
} from "@/app/shop/[shopSlug]/_components/agency-check/agency-check-copy";
import {
  addAgencyListedCardsAction,
  agencyCheckAction,
} from "@/app/shop/[shopSlug]/divers/[personId]/agency-check-actions";
import type { DaySpine as DaySpineData } from "@/features/day/today";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";

/**
 * A "certification pending" row's "Check with <agency>" (H-20261008-cert-check-extension) is the diver
 * record's own action, bound to the shop. Its outcome and Undo live above the
 * rows: a row whose card the check certifies leaves the list on the refresh
 * that follows. The other cards a match's page lists (layer 3) are offered
 * under the Needs you list (`AgencyListedOffersSlot`), each naming the diver
 * with a link to their record.
 */
export function TodayAgencyCheck({
  shopSlug,
  t,
  locale,
  timeZone,
  cards,
  children,
}: {
  shopSlug: string;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  /** The pending cards of the next three days, for a "Check all" above the rows (extension-certs-18). */
  cards: readonly AgencyCheckableCard[];
  children: ReactNode;
}) {
  return (
    <AgencyCheckHost
      action={agencyCheckAction.bind(null, shopSlug)}
      addListedAction={addAgencyListedCardsAction.bind(null, shopSlug)}
      offersAt="slot"
      copies={agencyCheckCopies(t)}
      locale={locale}
      timeZone={timeZone}
    >
      {cards.length > 0 ? (
        <AgencyCheckAll cards={cards} copy={agencyCheckAllCopy(t, cards.length, "days")} />
      ) : null}
      {children}
    </AgencyCheckHost>
  );
}

/** How far ahead Today's "Check all" reaches: the departures of the next three days. */
const CHECK_ALL_AHEAD_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * **Every pending card Today's rows offer to check, for the next three days**
 * (extension-certs-18): the "certification pending" rows of today's and
 * tomorrow's departures, the desk and the week, each card once, earliest
 * departure first. The same cards the rows' own buttons check, so a "Check
 * all" here is those buttons pressed in turn.
 */
export function agencyCheckCardsAhead(spine: DaySpineData, now: Date): AgencyCheckableCard[] {
  const until = now.getTime() + CHECK_ALL_AHEAD_MS;
  const actions = [
    ...spine.stations.flatMap((station) => station.rows),
    ...spine.desk,
    ...spine.tomorrow.stations.flatMap((station) => station.rows),
    ...spine.week.rows,
  ]
    .filter((action) => action.agencyCheck && action.dueAt && action.dueAt.getTime() <= until)
    .sort((a, b) => (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0));
  const seen = new Set<string>();
  const cards: AgencyCheckableCard[] = [];
  for (const action of actions) {
    for (const card of action.agencyCheck?.cards ?? []) {
      if (seen.has(card.certificationId)) continue;
      seen.add(card.certificationId);
      cards.push(card);
    }
  }
  return cards;
}
